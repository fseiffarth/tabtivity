import { createContext, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useUiStyle } from "../../hooks/useUiStyle";
import { findGroup, useTabsStore } from "../../stores/tabs";

type FocusTarget = { scope: string; groupId: string };
type PaneLayout = { groupId: string | null; focus: (groupId: string | null) => void };

// Pane focus and the split menu work in both styles. Only the main workspace
// owns the dock: a popout or the root overlay gets no provider, since it has
// its own layout and must never offer a control that changes the main one.
export const PaneWorkspace = createContext<PaneLayout | null>(null);
export const usePaneWorkspace = () => useContext(PaneWorkspace);

function subscribeWidth(notify: () => void) {
  window.addEventListener("resize", notify);
  return () => window.removeEventListener("resize", notify);
}

function widthTier() {
  return window.innerWidth <= 640 ? "narrow" : window.innerWidth < 920 ? "medium" : "wide";
}

export function useWorkspaceLayout(scope: string) {
  const classic = useUiStyle() === "classic";
  const tier = useSyncExternalStore(subscribeWidth, widthTier);
  const split = useTabsStore((s) => s.layout?.type === "split");
  const [target, setTarget] = useState<FocusTarget | null>(null);
  // Reveal the normal tree on navigation, detach, closing the focused group
  // or entering the separate, tab-bar-free fullscreen mode.
  const valid = useTabsStore((s) => !!target && s.scope === target.scope &&
    !s.fullscreenGroupId && s.focusedGroupId === target.groupId &&
    !!findGroup(s.layout, target.groupId));
  const groupId = valid && target?.scope === scope ? target.groupId : null;
  useEffect(() => {
    if (target && !groupId) setTarget(null);
  }, [target, groupId]);
  const focus = useCallback((id: string | null) => {
    if (id) useTabsStore.getState().focusGroup(id);
    setTarget(id ? { scope, groupId: id } : null);
  }, [scope]);
  const workspace = useMemo(() => ({ groupId, focus }), [groupId, focus]);
  return {
    workspace,
    classic,
    focusing: groupId !== null,
    // Borrowing the overlay on a narrow window is a Classic behavior.
    compact: classic && (tier === "narrow" || (tier === "medium" && split)),
  };
}
