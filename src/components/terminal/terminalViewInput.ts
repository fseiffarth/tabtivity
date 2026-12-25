import type { MutableRefObject, RefObject } from "react";
import type { Terminal } from "@xterm/xterm";
import { invoke } from "@tauri-apps/api/core";
import type { useT } from "../../lib/i18n";
import { IS_MAC } from "../../lib/platform";
import { useProjectsStore } from "../../stores/projects";
import { useSettingsStore } from "../../stores/settings";
import { noteUserInput } from "../../stores/activity";
import { copyText as writeClipboard, readClipboardText } from "../../lib/terminal/copyText";
import { pasteClipboardImage } from "../../lib/terminal/terminalDrop";
import { writePtyInput } from "../../lib/terminal/terminalInput";
import { CSI_U_SHIFT_TAB, FORCE_SELECTION_MODIFIER, agentMouseDownAction, altArrowWordJump, isCodexCommand, suppressNativeContextMenu } from "../../lib/terminal/terminalControl";
import { terminalYieldsChord } from "../../lib/shortcuts/terminalTabChord";
import { terminalChordFor, zoomFor, type ShortcutMap } from "../../lib/shortcuts/shortcuts";
import { copyableSelection, installMouseModeGuard, joinedSelectionText } from "../../lib/terminal/terminalSelection";
import { keySelectHighlight, keySelectRange, keySelectStep, scrollToShow, startKeySelect, type KeySelectState } from "../../lib/terminal/keyboardSelect";
import { SIGN_IN_CARD_CLASS } from "./TerminalSignInCard";
import { SERVER_CHIPS_CLASS } from "./TerminalServerChips";
import type { TerminalDisposables, TerminalLife } from "./terminalViewLife";
import { AGENT_FONT_KEY, AGENT_ZOOM_EVENT, DEFAULT_FONT_SIZE, clampFontSize } from "./terminalViewLook";

// Hoisted to module scope: keystroke input fires this on every key, so we reuse
// one encoder rather than allocating a `new TextEncoder()` per keystroke. The
// resulting `Uint8Array` is passed straight to `pty_write` (Tauri v2 ships typed
// arrays to a `Vec<u8>` command directly), avoiding the per-key `Array.from`.
export const PTY_ENCODER = new TextEncoder();

/** Whether a pane-level mouse event came from the sign-in card or a server
 *  chip, which the terminal's own mouse handling must leave alone. */
function fromSignInCard(e: Event): boolean {
  return e.target instanceof Element && !!e.target.closest(`.${SIGN_IN_CARD_CLASS}, .${SERVER_CHIPS_CLASS}`);
}

/** What the user's hands do to a terminal pane: copy and paste, keyboard
 *  select, the pane's own key chords, the mouse gestures and the font zoom. */
export function createTerminalPaneInput(life: TerminalLife, { id, cmd, zoomable, containerRef, termRef, doFitRef, tRef, copiedNoticeRef, copyFailedRef, linkCopiedRef, setKeySelecting, hoveredLinkNow, cancelLinkOpen }: {
  id: string;
  cmd: string;
  zoomable: boolean;
  containerRef: RefObject<HTMLDivElement>;
  termRef: MutableRefObject<Terminal | null>;
  doFitRef: MutableRefObject<(() => void) | null>;
  tRef: MutableRefObject<ReturnType<typeof useT>>;
  copiedNoticeRef: MutableRefObject<(text: string) => string>;
  copyFailedRef: MutableRefObject<string>;
  linkCopiedRef: MutableRefObject<string>;
  setKeySelecting: (on: boolean) => void;
  /** The link under the pointer, and the open a click on it queued. */
  hoveredLinkNow: () => string | null;
  cancelLinkOpen: () => void;
}) {
  // Copy-on-select: a mouse-made selection (drag, double/triple-click) copies
  // itself to the clipboard with no chord needed, matching most native
  // terminals. xterm fires `onSelectionChange` once, from inside its own
  // mouseup handler, so the copy is made right there. Right-click on a
  // selection, Ctrl+Shift+C and keyboard select copy explicitly.
  //
  // The copied text rejoins the rows tmux and the agent CLIs wrapped
  // (`copyableSelection`); an Alt-drag column selection is copied as drawn.
  // Every copy the user makes goes through here so each one is announced in
  // the same transient toast the OSC 52 path uses, once the clipboard took it
  // — and a refused one says so.
  //
  // Through the backend first, like OSC 52 (`copyText`): the webview's
  // `navigator.clipboard` writes only while WebKit still counts the press as
  // a user gesture, and it drops some mouse-up copies outright. The webview
  // stays as the fallback (and for text past the backend's cap).
  const copyToClipboard = (text: string) => {
    writeClipboard(text)
      .then(() => useProjectsStore.setState({ switchToast: copiedNoticeRef.current(text) }))
      .catch(() => useProjectsStore.setState({ switchToast: copyFailedRef.current }));
  };
  let columnSelect = false;
  // Keyboard select (see lib/terminal/keyboardSelect): the cursor and anchor
  // while the mode is on, drawn with xterm's own selection. Its steps are not
  // copies, so copy-on-select stands aside until Enter copies the result.
  let keySelect: KeySelectState | null = null;
  // Mouse-mode escapes from the program would otherwise wipe a selection —
  // mid-drag included — whenever they arrive (see `installMouseModeGuard`).
  let mouseModeGuard: ReturnType<typeof installMouseModeGuard> | null = null;
  const registerSelection = (term: Terminal, termDisposables: TerminalDisposables) => {
    term.onSelectionChange(() => {
      if (keySelect) return;
      const sel = copyableSelection(term, columnSelect);
      if (sel) copyToClipboard(sel);
    });
    mouseModeGuard = installMouseModeGuard(term);
    termDisposables.push(mouseModeGuard);
  };

  // Keyboard select only ever runs on a built terminal (its keys come through
  // xterm); the guards below are for the type, not for a path that happens.
  const drawKeySelect = () => {
    const term = life.term();
    if (!keySelect || !term) return;
    const { column, row, length } = keySelectHighlight(keySelect, term.cols);
    term.select(column, row, length);
    const top = scrollToShow(keySelect.cursor.y, term.buffer.active.viewportY, term.rows);
    if (top !== null) term.scrollToLine(top);
  };
  const enterKeySelect = () => {
    const term = life.term();
    if (!term) return;
    const buf = term.buffer.active;
    keySelect = startKeySelect({ x: buf.cursorX, y: buf.baseY + buf.cursorY }, term.getSelectionPosition(), term.cols);
    setKeySelecting(true);
    drawKeySelect();
  };
  const leaveKeySelect = () => {
    if (!keySelect) return;
    keySelect = null;
    setKeySelecting(false);
    life.term()?.clearSelection();
  };
  // Copy what keyboard select holds (the cursor's row when nothing is
  // anchored) and leave the mode.
  const copyKeySelect = () => {
    const term = life.term();
    if (!keySelect || !term) return;
    const buf = term.buffer.active;
    const text = joinedSelectionText((y) => buf.getLine(y), term.cols, keySelectRange(keySelect, term.cols));
    leaveKeySelect();
    if (text.trim()) copyToClipboard(text);
  };
  const onKeySelectKey = (e: KeyboardEvent) => {
    const term = life.term();
    if (!keySelect || !term || e.key === "Shift" || e.key === "Control" || e.key === "Alt" || e.key === "Meta") return;
    const buf = term.buffer.active;
    const step = keySelectStep(keySelect, e, {
      cols: term.cols,
      rows: term.rows,
      length: buf.length,
      lineText: (y) => buf.getLine(y)?.translateToString(true) ?? "",
    }, IS_MAC);
    if (step.kind === "move") {
      keySelect = step.state;
      drawKeySelect();
    } else if (step.kind === "copy") copyKeySelect();
    else if (step.kind === "exit") leaveKeySelect();
  };

  // Paste the OS clipboard into the running program. `term.paste` rather than a
  // raw `writePtyInput`: it normalizes newlines to CR and — when the program
  // asked for bracketed paste, as every agent TUI does — wraps the text in the
  // `ESC[200~ … ESC[201~` markers that tell it "this is pasted, not typed". A
  // multi-line paste then lands in the composer as one block instead of a burst
  // of Enters that submits the first line and types the rest into what it
  // opened. The text leaves through xterm's own `onData` handler above, so it
  // counts as user input exactly like a keystroke does. A clipboard with no
  // text may hold an image (a screenshot): that is typed the way a dropped
  // file is (`pasteClipboardImage`).
  const pasteClipboard = () => {
    readClipboardText()
      .catch(() => "")
      .then((text) => {
        if (text) {
          life.term()?.paste(text);
          return;
        }
        void pasteClipboardImage(id, zoomable).then(({ text: typed, error }) => {
          if (typed) life.term()?.paste(typed);
          if (error) useProjectsStore.setState({ switchToast: tRef.current(error) });
        });
      });
  };

  // Copy/paste: xterm binds neither itself, so without this the terminal has no
  // way to copy a selection (the agent-terminal "can't copy" report). Use the
  // standard terminal chords — Ctrl+Shift+C copies the current selection, Ctrl+
  // Shift+V pastes clipboard text into the PTY — and deliberately leave plain
  // Ctrl+C alone so it still sends SIGINT to the running program (interrupting
  // an agent). Returning false swallows the chord so xterm doesn't also forward
  // it to the PTY as a control sequence.
  // Apply a new font size to this pane and (when `persist`) save + broadcast it
  // so every other open agent pane restyles to match. Refit on the next frame:
  // xterm needs a beat to re-measure the cell after fontSize changes before
  // FitAddon can read the new geometry.
  const applyFontSize = (size: number, persist: boolean) => {
    const term = life.term();
    const next = clampFontSize(size);
    // A pane not built yet reads the persisted size when it is (see
    // `buildTerm`), so there is nothing to apply here.
    if (term && next !== term.options.fontSize) {
      term.options.fontSize = next;
      requestAnimationFrame(() => { if (!life.cancelled()) doFitRef.current?.(); });
    }
    if (persist) {
      try {
        localStorage.setItem(AGENT_FONT_KEY, String(next));
      } catch {
        /* ignore storage failures */
      }
      window.dispatchEvent(new CustomEvent<number>(AGENT_ZOOM_EVENT, { detail: next }));
    }
  };

  // Codex is the one agent whose Shift+Tab has to be re-encoded on its way to
  // the PTY; resolved once here from the pane's command.
  const csiUShiftTab = isCodexCommand(cmd);

  const registerKeys = (term: Terminal) => term.attachCustomKeyEventHandler((e) => {
    if (e.type !== "keydown") return true;
    // Keyboard select owns every key while it is on: nothing reaches the
    // program (so an arrow never moves the agent's own cursor) and nothing
    // bubbles to the window's chords (Esc leaves the mode, not fullscreen).
    if (keySelect) {
      e.preventDefault();
      e.stopPropagation();
      onKeySelectKey(e);
      return false;
    }
    // Ctrl +/-/0 zoom (agent panes only). preventDefault stops WebKit's own
    // page-zoom; returning false stops xterm forwarding the chord to the PTY;
    // stopPropagation stops the WINDOW-level per-window zoom handler (useKeyboard
    // / DetachedApp) from ALSO webview-zooming — an agent pane zooms its FONT, not
    // the whole window.
    const overrides = useSettingsStore.getState().settings?.keyboard_shortcuts as ShortcutMap | undefined;
    const zoom = zoomable ? zoomFor(e, overrides) : null;
    if (zoom) {
      const cur = term.options.fontSize ?? DEFAULT_FONT_SIZE;
      e.preventDefault();
      e.stopPropagation();
      applyFontSize(zoom === "in" ? cur + 1 : zoom === "out" ? cur - 1 : DEFAULT_FONT_SIZE, true);
      return false;
    }
    // Ctrl+Shift+←/→ (as bound): the pane's previous / next tab. Left unhandled
    // so xterm neither sends it to the PTY nor cancels it, and the window's
    // keyboard handler steps the tab (lib/shortcuts/terminalTabChord). Plain
    // Shift+←/→ is deliberately left alone — an agent CLI (Codex) uses it.
    // F11 (the window's fullscreen toggle, as bound) is handed over the same way.
    if (terminalYieldsChord(e, overrides)) return false;
    // Shift+Tab in a Codex pane. xterm.js would send the legacy backtab, which
    // Codex's permission-mode cycle does not recognize — send the CSI-u form of
    // Tab+Shift it does read instead (see terminalControl.shiftTabForAgent).
    // Every other agent cycles on the backtab, so nothing else is re-encoded.
    if (csiUShiftTab && e.code === "Tab" && e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
      e.preventDefault();
      noteUserInput(id);
      writePtyInput(id, PTY_ENCODER.encode(CSI_U_SHIFT_TAB)).catch(console.error);
      return false;
    }
    // Copy / paste / keyboard select — Ctrl+Shift+C / V / X unless rebound
    // (`terminalChordFor`). preventDefault on each: returning false only
    // stops xterm, not the webview. WebKitGTK binds Ctrl+Shift+V to its own
    // paste command, whose native `paste` event lands on xterm's textarea
    // and pastes a second copy next to pasteClipboard's (the "pastes twice"
    // report).
    const termChord = terminalChordFor(e, overrides);
    if (termChord) {
      e.preventDefault();
      if (termChord === "terminalCopy") {
        const sel = copyableSelection(term, columnSelect);
        if (sel) copyToClipboard(sel);
      } else if (termChord === "terminalPaste") {
        pasteClipboard();
      } else {
        enterKeySelect();
      }
      return false;
    }
    // Plain Ctrl+V in an agent pane pastes too, as in a chat box. The agent
    // CLIs read it as "paste the clipboard's image", which a fenced one
    // cannot do itself (its private /tmp and /run hide the display), so the
    // image comes through `pasteClipboard` instead.
    if (zoomable && e.key.toLowerCase() === "v" && e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey) {
      e.preventDefault();
      pasteClipboard();
      return false;
    }
    // Alt+arrow keeps the word-jump encoding xterm 5 gave it (xterm 6 sends
    // the plain Alt form — see altArrowWordJump). Sent through `term.input`
    // so it leaves by the same `onData` path a keystroke does, and cancelled
    // the way xterm cancels a key it has sent.
    const wordJump = altArrowWordJump(e);
    if (wordJump) {
      e.preventDefault();
      e.stopPropagation();
      term.input(wordJump, true);
      return false;
    }
    return true;
  });

  // Agent-pane zoom: Ctrl+wheel scales the font; a window event keeps every
  // other open agent pane in sync with the shared level. Both are no-ops for
  // non-agent shells. The wheel listener is non-passive so it can preventDefault.
  // It listens in the capture phase and keeps the wheel from xterm: xterm 6's
  // scrollable element stops every wheel it gets — scrolling the buffer, or
  // sent to the program as a Ctrl+wheel report — so a listener on the way
  // back up never heard one, and Ctrl+wheel stopped zooming.
  const onWheel = (e: WheelEvent) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    e.stopPropagation();
    const cur = termRef.current?.options.fontSize ?? DEFAULT_FONT_SIZE;
    applyFontSize(cur + (e.deltaY < 0 ? 1 : -1), true);
  };
  // Typed as the global EventListener because the `Event` identifier is shadowed
  // here by Tauri's generic Event<T> import.
  const onZoomEvent: EventListener = (e) => {
    const size = (e as CustomEvent<number>).detail;
    if (typeof size === "number") applyFontSize(size, false);
  };

  // The pane mouse gestures (see `agentMouseDownAction`): a plain drag selects
  // even while the program holds the mouse — in every pane, since each local tab
  // sits in a `mouse on` tmux — and in agent panes a double-click pastes. Bound on the CONTAINER in the capture phase, which is the only place
  // that runs before xterm's own listeners — they sit on the terminal element
  // it creates *inside* this container — so a "paste" press can be taken away
  // from the selection service entirely and a "select" press can be handed to it
  // wearing the modifier it looks for.
  // Set by a right-click that copied: the `contextmenu` event that follows it
  // belongs to that click and must neither open a menu nor reach xterm.
  let swallowContextMenu = false;
  const onMouseDownCapture = (e: MouseEvent) => {
    const term = life.term();
    if (fromSignInCard(e) || !term) return;
    swallowContextMenu = false;
    // Right-click on selected text copies it and clears the highlight — the
    // Windows Terminal / PuTTY gesture. With nothing selected the press goes
    // on as before (to the program, which in Claude Code pastes).
    if (e.button === 2 && (keySelect || term.hasSelection())) {
      e.preventDefault();
      e.stopPropagation();
      swallowContextMenu = true;
      if (keySelect) {
        copyKeySelect();
      } else {
        const sel = copyableSelection(term, columnSelect);
        term.clearSelection();
        if (sel) copyToClipboard(sel);
      }
      return;
    }
    // Any other press hands selecting back to the mouse.
    leaveKeySelect();
    // A plain double-click on a link copies it, and only that: no open, no
    // word selection, no agent-pane paste.
    const hoveredLink = hoveredLinkNow();
    if (hoveredLink && e.button === 0 && e.detail === 2 && !(e.shiftKey || e.ctrlKey || e.altKey || e.metaKey)) {
      e.preventDefault();
      e.stopPropagation();
      cancelLinkOpen();
      invoke("copy_text_to_clipboard", { text: hoveredLink })
        .then(() => useProjectsStore.setState({ switchToast: linkCopiedRef.current }))
        .catch(() => {});
      return;
    }
    const action = agentMouseDownAction(e, term.modes.mouseTrackingMode !== "none", zoomable);
    if (e.button === 0 && action !== "paste") {
      // Read before the "select" branch below re-defines a modifier on the
      // event: Alt is what makes xterm draw a column selection.
      columnSelect = e.altKey;
      mouseModeGuard?.beginDrag();
    }
    if (action === "paste") {
      e.preventDefault();
      e.stopPropagation();
      term.focus();
      pasteClipboard();
    } else if (action === "select") {
      // The event object is what xterm reads the modifier off, so re-defining
      // the property on it is enough; nothing else in this window sees the
      // event afterwards.
      Object.defineProperty(e, FORCE_SELECTION_MODIFIER, { get: () => true });
    }
  };
  // On the document, not the container: a drag that ends outside the pane (the
  // usual way to grab the last line) releases there. A lost window focus ends
  // it too, so a release the webview never saw cannot hold mouse modes back.
  const onDocMouseUp = () => mouseModeGuard?.endDrag();
  // Every pane, not just agent ones: whichever program grabbed the mouse owns
  // the right-click (see `suppressNativeContextMenu`). The element is captured
  // here so the cleanup detaches every listener from the node it attached to:
  // on unmount the ref is null by then.
  // Capture phase, so the menu of a copying right-click is kept from xterm's
  // own handler (which would re-select the word under the pointer) as well.
  let contextMenuTarget: HTMLDivElement | null = null;
  const onContextMenu = (e: MouseEvent) => {
    const term = life.term();
    if (fromSignInCard(e)) return;
    if (swallowContextMenu) {
      swallowContextMenu = false;
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (term && suppressNativeContextMenu(e, term.modes.mouseTrackingMode !== "none")) e.preventDefault();
  };
  // A selection must survive the pointer resting on the pane. While the
  // program tracks all motion (an agent TUI's hover), xterm reports every
  // buttonless move to it as user input — and user input clears the
  // selection, so a drag's highlight vanished as soon as the mouse moved on.
  // Such moves are held back from xterm while text is selected; the program
  // misses hover only until the selection is copied, typed over or clicked away.
  const onMouseMoveCapture = (e: MouseEvent) => {
    const term = life.term();
    if (term && e.buttons === 0 && term.modes.mouseTrackingMode === "any" && (keySelect || term.hasSelection())) {
      e.stopPropagation();
    }
  };

  /** Put the pane's listeners on its element, the window and the document. */
  const attach = () => {
    contextMenuTarget = containerRef.current;
    contextMenuTarget?.addEventListener("contextmenu", onContextMenu, true);
    contextMenuTarget?.addEventListener("mousemove", onMouseMoveCapture, true);

    contextMenuTarget?.addEventListener("mousedown", onMouseDownCapture, true);
    if (zoomable) {
      contextMenuTarget?.addEventListener("wheel", onWheel, { passive: false, capture: true });
      window.addEventListener(AGENT_ZOOM_EVENT, onZoomEvent);
    }
    document.addEventListener("mouseup", onDocMouseUp);
    window.addEventListener("blur", onDocMouseUp);
  };
  /** Teardown: take them off again, and end keyboard select with the terminal
   *  it ran on (its legend would stay up over the next one). */
  const detach = () => {
    if (keySelect) {
      keySelect = null;
      setKeySelecting(false);
    }
    contextMenuTarget?.removeEventListener("contextmenu", onContextMenu, true);
    contextMenuTarget?.removeEventListener("mousemove", onMouseMoveCapture, true);
    contextMenuTarget?.removeEventListener("mousedown", onMouseDownCapture, true);
    if (zoomable) {
      contextMenuTarget?.removeEventListener("wheel", onWheel, true);
      window.removeEventListener(AGENT_ZOOM_EVENT, onZoomEvent);
    }
    document.removeEventListener("mouseup", onDocMouseUp);
    window.removeEventListener("blur", onDocMouseUp);
  };
  return { registerSelection, registerKeys, attach, detach };
}
