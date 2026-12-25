import { useEffect, useRef, useState, type MutableRefObject } from "react";
import type { Terminal } from "@xterm/xterm";
import { useSettingsStore } from "../../stores/settings";
import { splitPtyId } from "../../stores/activity";
import { changesOffered, readerAgent as readerAgentOf, readerOffered } from "../../lib/agents/agentReader";
import {
  publishReaderViewFacts,
  registerReaderViews,
  type ReaderViewId,
} from "../../lib/agents/readerSteering";
import { useAgentReaderStore, useReaderOpen } from "../../stores/agents/agentReader";
import { isDetachedWindow } from "../../stores/detachedContext";
import { usePaneTab } from "../tabs/paneTabContext";

/** Which view an agent pane shows — the CLI's terminal, its chat (the Reader),
 *  Diffs or Files — which ones it offers, and the switches between them. */
export function useTerminalReaderViews({ id, cmd, localOnly, remoteHostId, attachOnly, visible, readerAlways, readerHidden, host, termRef }: {
  id: string;
  cmd: string;
  localOnly: boolean;
  remoteHostId: string | null;
  attachOnly: boolean;
  visible: boolean;
  readerAlways: boolean;
  readerHidden: boolean;
  /** The pane's element: the chat's text box and the panels are found in it. */
  host: HTMLElement | null;
  termRef: MutableRefObject<Terminal | null>;
}) {
  // The Reader over an agent pane (`TerminalReaderView`): offered only for a
  // CLI whose transcript Tabtivity reads. `usePaneTab`: a popout's tabs store
  // holds no tabs. Every view of the tab offers it: an attach-only one (a
  // popout, the root console, an overlay's docked column, Tabby) is where the
  // tab is drawn while its owning pane stands down, and the composer types
  // through the owner's input registration (`scheduledAgentInput`).
  const readerIds = splitPtyId(id);
  const readerTab = usePaneTab(readerIds?.scope, readerIds?.key);
  // A tab on a remote project's host: its conversation is read off that host.
  const readerOnHost = !localOnly && !!remoteHostId;
  const readerAvailable = readerOffered(readerTab, readerOnHost);
  const readerAgent = readerTab ? readerAgentOf(readerTab) : cmd;
  const readerPreferred = useReaderOpen(readerAgent, readerAvailable);
  const readerTopBar = readerAvailable && !readerAlways;
  /** This pane's Diffs or Files tab: the pane's own, unlike the Chat/Terminal
   * choice (per CLI) — a full-pane view must not take over every pane of the
   * CLI, nor a Tabby chat, which has no tabs to leave it by. Never remembered. */
  const [panelPicked, setPanelPicked] = useState<"changes" | "files" | null>(null);
  /** The conversation on screen changed a file (`TerminalReaderView`'s probe):
   * until it did, the Diffs tab is greyed out. */
  const [changesKnown, setChangesKnown] = useState(false);
  // Diffs reads the conversation's files here, which a host tab's are not.
  const changesOn = panelPicked === "changes" && readerTopBar && changesOffered(readerAgent) && !readerOnHost;
  /** The conversation on screen names a file (`TerminalReaderView`'s list):
   * until it does, the Files tab is greyed out. */
  const [filesKnown, setFilesKnown] = useState(false);
  const filesOn = panelPicked === "files" && readerTopBar;
  const panelOn = changesOn || filesOn;
  const readerOn = readerAlways ? readerAvailable && !readerHidden : readerAvailable && (readerPreferred || panelOn);
  // The host's Terminal switch hands the keys to the CLI's screen.
  useEffect(() => {
    if (!readerAlways || !readerHidden) return;
    const timer = setTimeout(() => termRef.current?.focus(), 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `termRef` is a ref
  }, [readerAlways, readerHidden]);
  /** The chat in the side panel (`reader_side_chat`, the top bar's switch
   * beside the views): only the main window's own panes have its side panel;
   * an attach-only view (cockpit, root, Tabby) would pull the chat out from
   * under its own window. */
  const sideChatOffered = readerTopBar && !attachOnly && !isDetachedWindow();
  const sideChatOn = useSettingsStore((s) => s.settings?.reader_side_chat ?? false);
  /** On Terminal with the switch on, the chat stays read for the side panel,
   * beside the CLI's own screen. */
  const chatBesideTerminal = sideChatOffered && sideChatOn && !readerOn;
  const [readerNavigationSlot, setReaderNavigationSlot] = useState<HTMLSpanElement | null>(null);
  const [readerActionSlot, setReaderActionSlot] = useState<HTMLSpanElement | null>(null);
  const setReader = (on: boolean) => {
    setPanelPicked(null);
    useAgentReaderStore.getState().set(readerAgent, on);
    if (!on) setTimeout(() => termRef.current?.focus(), 0);
  };
  /** Leave Diffs, Files (or the terminal) for this pane's chat. */
  const showReaderChat = () => {
    setPanelPicked(null);
    if (!readerPreferred) useAgentReaderStore.getState().set(readerAgent, true);
  };

  // Keyboard steering switches this pane's view through `readerSteering`: the
  // view shown now, the views the strip offers (its enabled tabs), and the
  // switch itself. Registered only while the strip is drawn and the pane is
  // visible; the target reads the latest render through a ref.
  const readerViewNow: ReaderViewId = !readerOn ? "terminal" : changesOn ? "changes" : filesOn ? "files" : "chat";
  const readerViewsOffered: ReaderViewId[] = ["chat"];
  if (readerTopBar && (filesOn || filesKnown)) readerViewsOffered.push("files");
  if (changesOffered(readerAgent) && !readerOnHost && (changesOn || changesKnown)) readerViewsOffered.push("changes");
  if (readerTopBar) readerViewsOffered.push("terminal");
  /** Put the keys where `view` takes them: the chat's text box, a panel's own
   * root, else the terminal. */
  const focusReaderView = (view: ReaderViewId) => {
    const box = view === "chat" ? host?.querySelector<HTMLTextAreaElement>(".terminal-reader-composer textarea") : null;
    if (box) box.focus();
    else if (view === "changes" || view === "files") host?.querySelector<HTMLElement>(".terminal-changes")?.focus();
    else termRef.current?.focus();
  };
  const selectReaderView = (view: ReaderViewId) => {
    if (view === readerViewNow) return;
    if (view === "terminal") {
      setReader(false); // focuses the terminal itself
      return;
    }
    if (view === "chat") showReaderChat();
    else setPanelPicked(view);
    // The panel is not mounted until this render commits.
    setTimeout(() => focusReaderView(view), 0);
  };
  const readerSteerRef = useRef({ view: readerViewNow, offered: readerViewsOffered, select: selectReaderView });
  readerSteerRef.current = { view: readerViewNow, offered: readerViewsOffered, select: selectReaderView };
  const readerSteerOn = readerTopBar && visible;
  useEffect(() => {
    if (!readerSteerOn) return;
    return registerReaderViews(id, {
      view: () => readerSteerRef.current.view,
      offered: () => readerSteerRef.current.offered,
      show: (view) => readerSteerRef.current.select(view),
    });
  }, [id, readerSteerOn]);
  const readerOfferedKey = readerViewsOffered.join();
  useEffect(() => {
    if (!readerSteerOn) return;
    const facts = { view: readerViewNow, offered: readerSteerRef.current.offered };
    publishReaderViewFacts(id, facts);
    return () => publishReaderViewFacts(id, null, facts);
    // `readerOfferedKey` stands for the offered list (a new array every render).
  }, [id, readerSteerOn, readerViewNow, readerOfferedKey]);
  return {
    readerOnHost, readerAvailable, readerAgent, readerTopBar, readerOn, readerViewNow,
    setPanelPicked, changesOn, changesKnown, setChangesKnown, filesOn, filesKnown, setFilesKnown, panelOn,
    sideChatOffered, chatBesideTerminal,
    readerNavigationSlot, setReaderNavigationSlot, readerActionSlot, setReaderActionSlot,
    setReader, showReaderChat, focusReaderView,
  };
}
