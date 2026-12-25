import { useEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import { noteAgentSessionStart, noteAgentTurn, notePtyOutput } from "../../stores/activity";
import { onAnyTerminalOutput } from "../../lib/terminal/terminalBus";
import { noteActivityDigests, type ActivityDigest } from "../../lib/terminal/activityDigests";
import { useAgentClearUndoStore } from "../../stores/agents/agentClearUndo";
import { noteAutoNameRoll, startAutoTabNames } from "../../stores/agents/autoTabNames";
import { useAgentResumeCostStore, type ResumeCost } from "../../stores/agents/agentResumeCost";
import { useAgentPermissionModeStore } from "../../stores/agents/agentPermissionMode";
import type { AgentTurnState } from "../../stores/activity";
import { noteTerminalOutputChars } from "../../dev/terminalOutputRate";
import { subscribeTauri } from "../../hooks/useTauriListener";

/** Feeds the tab-activity stores from the backend's terminal and agent-hook
 *  events. Mounted once, by `AppShell`. */
export function useAgentActivityFeed(): void {
  // Track per-project terminal activity for the running-task pill indicator.
  // One global listener covers background projects too (their PTYs keep
  // emitting even while their tab views are unmounted).
  useEffect(() => {
    // Off the terminal bus's one `terminal-output` listener rather than a
    // second `listen()` of our own: Tauri evaluates a script per listener with
    // the payload inlined, so a second one parsed every chunk twice.
    const unlisten = onAnyTerminalOutput((id, data) => {
      // The chunk itself rides along: the store classifies a quiet agent tab —
      // finished vs blocked on a prompt — off its tail.
      notePtyOutput(id, data);
      // Development-only transport-rate readout in the side-panel footer.
      // Count here because this is already the one app-wide tap: adding a
      // second one just for profiling would add dispatch work to the hot
      // path being measured. Vite folds this branch away in production.
      if (import.meta.env.DEV) {
        noteTerminalOutputChars(id, data.length);
      }
    });
    // A HIDDEN pane's PTY emits no terminal-output at all (visible-only
    // streaming): the backend condenses its output into throttled digests,
    // every hidden PTY's in one event per tick (`noteActivityDigests`).
    // (`terminal-replay`, the show-again catch-up, is deliberately NOT fed in
    // here: its bytes were already digested live, and re-noting them would
    // flash a quiet tab "working" on every show.)
    const unlistenDigest = subscribeTauri(() =>
      listen<ActivityDigest[]>("terminal-activity-batch", (ev) => {
        noteActivityDigests(ev.payload);
      }),
    );
    // What the agent's OWN hooks say its turn is doing (working / decision /
    // done), relayed by `services::agent_turn` off the per-tab record the hook
    // script writes. The authority for the tab's marks wherever it speaks; the
    // byte classifier above stays for agents that fire no hooks.
    const unlistenTurn = subscribeTauri(() =>
      listen<{ id: string; state: AgentTurnState; job?: boolean; replay?: boolean; asyncAsk?: boolean }>("agent-turn", (ev) => {
        noteAgentTurn(ev.payload.id, ev.payload.state, !!ev.payload.job, !!ev.payload.replay, !!ev.payload.asyncAsk);
        // A prompt went into the new conversation: the clear is no longer undone
        // by resuming — that would leave the prompt behind.
        if (ev.payload.state === "working") useAgentClearUndoStore.getState().dismiss(ev.payload.id);
        // …and a resume's cold-cache cost is spent by the first prompt.
        if (ev.payload.state === "working") useAgentResumeCostStore.getState().dismiss(ev.payload.id);
      }),
    );
    // How a tab's session just (re)started, off the same hook's source record:
    // a `/clear` offers "Undo clear" on that terminal until the next prompt.
    const unlistenRoll = subscribeTauri(() =>
      listen<{ id: string; source: string; resume?: ResumeCost | null }>("agent-session-roll", (ev) => {
        useAgentClearUndoStore.getState().noteRoll(ev.payload.id, ev.payload.source);
        useAgentResumeCostStore.getState().noteRoll(ev.payload.id, ev.payload.source, ev.payload.resume);
        noteAgentSessionStart(ev.payload.id, ev.payload.source);
        noteAutoNameRoll(ev.payload.id, ev.payload.source);
      }),
    );
    // The permission mode Claude's hook last recorded for a tab (read only):
    // a local-model tab in auto mode shows why its commands are refused.
    const unlistenMode = subscribeTauri(() =>
      listen<{ id: string; mode: string }>("agent-permission-mode", (ev) => {
        useAgentPermissionModeStore.getState().note(ev.payload.id, ev.payload.mode);
      }),
    );
    // Agent tabs take the name of their first prompt (Settings → Agents).
    const stopAutoNames = startAutoTabNames();
    return () => { unlisten(); unlistenDigest(); unlistenTurn(); unlistenRoll(); unlistenMode(); stopAutoNames(); };
  }, []);
}
