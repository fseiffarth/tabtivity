import { useEffect, useMemo } from "react";
import { promptOrigins } from "../../lib/agents/prompt/origin";
import { listen } from "@tauri-apps/api/event";
import { subscribeTauri } from "../../hooks/useTauriListener";
import { useAgentPromptsStore, type SentAgentPrompt } from "../../stores/agents/agentPrompts";
import type { TabEntry } from "../../stores/tabs";
import { ASSISTANT_SCOPE } from "../../lib/assistant";
import type { SubagentStep } from "../../../mobile-web/src/terminal/subagents";
import type { TranscriptTurn } from "../../../mobile-web/src/terminal/transcriptTurns";

const NO_HISTORY: readonly SentAgentPrompt[] = [];

/** Where each prompt of the session was sent from, by its turn's key; null on a
 * subagent's conversation. */
export function useReaderPromptOrigins({ visible, scope, tab, openStep, turns }: {
  visible: boolean;
  scope: string;
  tab: TabEntry | undefined;
  openStep: SubagentStep | undefined;
  turns: readonly TranscriptTurn[];
}) {
  // Each prompt's sender, off the project's prompt history (which the phone's
  // sends, the composer's and adopted terminal prompts all reach). Not on a
  // subagent's conversation: its brief was the agent's, not a screen's.
  const promptHistory = useAgentPromptsStore((state) => state.historyByProject[scope]);
  const historyLoaded = promptHistory !== undefined;
  useEffect(() => {
    if (!visible || historyLoaded || scope === ASSISTANT_SCOPE) return;
    void useAgentPromptsStore.getState().loadHistory(scope).catch(() => []);
  }, [visible, historyLoaded, scope]);
  // This window's own sends update the store as they write; a write from
  // another window (a popout's composer, the main window's phone bridge)
  // reaches this one's store only through the backend's change event.
  useEffect(() => {
    if (!visible || scope === ASSISTANT_SCOPE) return;
    return subscribeTauri(() => listen("agent-prompts-changed", () => {
      void useAgentPromptsStore.getState().loadHistory(scope).catch(() => []);
    }));
  }, [visible, scope]);
  const origins = useMemo(
    () => (tab && !openStep ? promptOrigins(promptHistory ?? NO_HISTORY, turns.filter((turn) => turn.kind === "prompt" && !turn.command), tab) : null),
    [tab, openStep, promptHistory, turns],
  );
  return origins;
}
