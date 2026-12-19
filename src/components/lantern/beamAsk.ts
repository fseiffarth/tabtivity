import { aiIsOff } from "../../lib/aiSwitch";
import { ASSISTANT_SCOPE, isDesktopAssistantChat } from "../../lib/assistant";
import { sendSteeringPrompt } from "../../lib/shortcuts/steeringAgent";
import { showAssistant, useAssistantViewStore } from "../../stores/assistantView";
import { useTabsStore, type TabEntry } from "../../stores/tabs";

/**
 * The Beam's `?` scope (plan B5): ask the assistant. The chat it goes to is the
 * one Tabby's cockpit view shows (else the desktop's newest), the same tab the view
 * would type into; nothing is asked when there is no chat yet (the view then
 * starts one) or while the AI switch is off — the view just opens.
 */
export function assistantChat(): TabEntry | null {
  const chats = (useTabsStore.getState().tabsByScope[ASSISTANT_SCOPE] ?? []).filter(isDesktopAssistantChat);
  const key = useAssistantViewStore.getState().selectedKey;
  return chats.find((tab) => tab.key === key) ?? chats[chats.length - 1] ?? null;
}

export function askAssistant(question: string): void {
  const chat = assistantChat();
  showAssistant(chat?.key);
  if (!question.trim() || !chat || aiIsOff()) return;
  void sendSteeringPrompt(chat, question.trim()).catch(() => {});
}
