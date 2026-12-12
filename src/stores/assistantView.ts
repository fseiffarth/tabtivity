import { create } from "zustand";

import { isDetachedWindow } from "./detachedContext";
import { isViewShown, useRootOverlayStore } from "./rootOverlay";

/**
 * The chat shown in **Tabby's view** of the cockpit window
 * (`components/assistant/AssistantView`), opened by the window's view strip,
 * the Open Tabby chord, or `showAssistant` (a `jumpToTab` aimed at one of its
 * chats).
 *
 * A store rather than view state because the window mounts only the view it
 * shows, and the chat shown must survive a switch away and back. It holds only
 * ids: the chats themselves are the assistant scope's tabs
 * (`stores/assistantScope`), and the CLI/model options are read by the view
 * while it is up.
 */
interface AssistantViewState {
  /** The shown chat's tab key; `null` until one is picked (the view then falls
   *  back to the newest chat, or starts one when there is none). */
  selectedKey: string | null;
  select: (chatKey: string) => void;
  /** A chat was deleted: stop pointing at it. */
  forget: (chatKey: string) => void;
}

export const useAssistantViewStore = create<AssistantViewState>((set) => ({
  selectedKey: null,
  select: (chatKey) => set({ selectedKey: chatKey }),
  forget: (chatKey) => set((s) => (s.selectedKey === chatKey ? { selectedKey: null } : s)),
}));

/** Show Tabby's view of the cockpit window — on `chatKey` when given, else on
 *  what it showed last. With the experiment off the window's gate refuses it
 *  (`lib/cockpit/viewGates`); a popout has no cockpit window to open. */
export function showAssistant(chatKey?: string) {
  if (isDetachedWindow()) return;
  if (chatKey) useAssistantViewStore.getState().select(chatKey);
  useRootOverlayStore.getState().openView("assistant");
}

/** The Open Tabby chord (`useSteering`), as `toggleRootConsole` is Root's:
 *  closed -> Tabby; up on another view -> switch to Tabby; on Tabby -> close. */
export function toggleAssistant() {
  if (isViewShown("assistant")) useRootOverlayStore.getState().close();
  else showAssistant();
}
