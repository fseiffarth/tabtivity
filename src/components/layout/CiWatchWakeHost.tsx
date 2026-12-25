import { useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { subscribeTauri } from "../../hooks/useTauriListener";
import { aiIsOff } from "../../lib/aiSwitch";
import { GIT_PUSH_MCP_CHANGED } from "../../lib/ciAutopilot";
import { queuePromptForTab } from "../../stores/agents/agentPrompts";
import { useSettingsStore } from "../../stores/settings";

/** `git_ci_watch_wake_claim`. */
interface CiWatchWakes {
  notice: string;
  targets: { projectId: string; scheduleTargetId: string }[];
}

/**
 * Queues the wake of a finished CI watch (`ci_watch`): on every git-lane change
 * it claims what is due and queues the backend's fixed notice for each tab
 * through `queuePromptForTab` — the scheduler's idle gate, never `whileBusy`.
 * No CI text reaches a prompt. The claim holds the opt-in and the budgets;
 * this host only queues. Mounted once in the main window.
 */
export function CiWatchWakeHost() {
  const aiOff = useSettingsStore((s) => s.settings?.ai_off === true);

  useEffect(() => {
    if (aiOff) return;
    let running = false;
    let again = false;
    const pass = async () => {
      if (running) {
        again = true;
        return;
      }
      running = true;
      try {
        do {
          again = false;
          if (aiIsOff()) return;
          const wakes = await invoke<CiWatchWakes | null>("git_ci_watch_wake_claim", {}).catch(() => null);
          for (const target of wakes?.targets ?? []) {
            await queuePromptForTab(target.projectId, target.scheduleTargetId, wakes!.notice).catch(() => undefined);
          }
        } while (again);
      } finally {
        running = false;
      }
    };
    void pass();
    return subscribeTauri(() => listen(GIT_PUSH_MCP_CHANGED, () => void pass()));
  }, [aiOff]);

  return null;
}
