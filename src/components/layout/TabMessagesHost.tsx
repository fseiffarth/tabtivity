import { useEffect, useMemo } from "react";
import { listen } from "@tauri-apps/api/event";
import { subscribeTauri } from "../../hooks/useTauriListener";
import { aiIsOff } from "../../lib/aiSwitch";
import { claimTabMessageWakes, setTabMessagesWakeActive, TABS_MCP_CHANGED } from "../../lib/window/tabsMcp";
import { queuePromptForTab } from "../../stores/agents/agentPrompts";
import { useProjectsStore } from "../../stores/projects";
import { useSettingsStore } from "../../stores/settings";
import { anyHelperLive, useTabHelpersStore } from "../../stores/tabHelpers";

/**
 * Tab messaging's per-project idle wake (`docs/done/tab_messaging_mcp_plan.md`,
 * step 7; off by default, `tab_messages_wake`). On every `tabs-mcp-changed`
 * it asks the backend's claim for each opted-in project and queues what the
 * claim returns: the host's fixed notice, for each tab with a new unread
 * batch, through `queuePromptForTab` — the scheduler's idle gate, so the
 * notice lands only once the tab is idle. Message text never reaches a prompt.
 * The claim itself re-reads the opt-in and the switch and holds the budget
 * (one wake per batch, six per tab per hour); this host only queues.
 *
 * Mounted once in the main window. Listens only while some project opts in;
 * the typing report also runs while a helper does.
 */
export function TabMessagesHost() {
  const projects = useProjectsStore((s) => s.projects);
  const aiOff = useSettingsStore((s) => s.settings?.ai_off === true);
  const optedIn = useMemo(
    () => projects.filter((p) => p.tab_messages_wake === true && !p.remote).map((p) => p.id).join("\n"),
    [projects],
  );

  // The user's typing starts a chain's rounds over (`tabs_mcp::human_input`):
  // reported while some project opts in to the wake, or a helper runs, because
  // a helper's deliveries obey the same bound with the wake off.
  const helperLive = useTabHelpersStore(anyHelperLive);
  useEffect(() => {
    setTabMessagesWakeActive((!!optedIn && !aiOff) || helperLive);
    return () => setTabMessagesWakeActive(false);
  }, [optedIn, aiOff, helperLive]);

  useEffect(() => {
    if (!optedIn || aiOff) return;
    const scopes = optedIn.split("\n");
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
          for (const scope of scopes) {
            const wake = await claimTabMessageWakes(scope);
            if (!wake) continue;
            for (const target of wake.scheduleTargetIds) {
              await queuePromptForTab(scope, target, wake.notice).catch(() => undefined);
            }
          }
        } while (again);
      } finally {
        running = false;
      }
    };
    void pass();
    const unlisten = subscribeTauri(() => listen(TABS_MCP_CHANGED, () => void pass()));
    return unlisten;
  }, [optedIn, aiOff]);

  return null;
}
