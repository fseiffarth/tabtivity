import { useEffect } from "react";
import { useTabsStore } from "../../stores/tabs";
import { ASSISTANT_SCOPE } from "../../lib/assistant";
import { useAssistantWarmStart } from "../../lib/assistantWarm";

/**
 * Persists the Tabby scope (`stores/assistantScope`). `CenterPanel` saves only
 * the ACTIVE scope, and the assistant scope never is, so its chats (opened,
 * closed, reordered, labelled) would otherwise never reach
 * `sessions/assistant/`. The root console's host does the same for root.
 *
 * `localFile` is always `""`: the scope has no project tree to export into.
 * An absent key means "never hydrated" (a save now would erase the saved
 * chats), so nothing is written until the view, the warm-up or the phone restored the
 * scope. Renders nothing; mounted once, at the shell.
 *
 * It also runs Tabby's warm start (`lib/assistantWarm`): once the window has
 * settled, the saved cloud-CLI chat the view would show is started in the
 * background, so opening Tabby finds it at its prompt.
 */
export function AssistantScopeHost() {
  useAssistantWarmStart();
  const chats = useTabsStore((s) => s.tabsByScope[ASSISTANT_SCOPE]);
  const layout = useTabsStore((s) => s.layoutByScope[ASSISTANT_SCOPE]);
  useEffect(() => {
    if (chats === undefined) return;
    const timer = window.setTimeout(() => {
      useTabsStore.getState().persistScope(ASSISTANT_SCOPE, "").catch(() => {});
    }, 300);
    return () => window.clearTimeout(timer);
  }, [chats, layout]);
  return null;
}
