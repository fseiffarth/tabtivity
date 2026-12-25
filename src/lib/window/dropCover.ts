/**
 * A popout's tab is dropped by geometry, which also matches a window that is
 * minimised, on another Space or behind something else. Before the drop counts,
 * each matched window is asked whether it is really what lies under the pointer
 * (`detached_window_frontmost`). Unknown, a failing call or an older backend
 * (which answers a bool) keep the geometric answer.
 */
import { invoke } from "@tauri-apps/api/core";

async function covered(label: string, source: string): Promise<boolean> {
  try {
    const answer = await invoke<unknown>("detached_window_frontmost", {
      registryId: label,
      coverSource: source,
    });
    return answer === "covered";
  } catch {
    return false;
  }
}

/**
 * `settle` a popout-sourced drop, without the windows the user cannot see at the
 * release point. `gesture` names the drag in flight: one replaced or expired
 * while the answer was out is not settled. A cancelled drop, or one without
 * desktop coordinates, is settled at once.
 */
export function settleSeen<
  T extends { cancelled: boolean; inMain: boolean; overPopoutId: string | null; phys: unknown },
>(
  mainLabel: string,
  popoutLabel: string | undefined,
  from: { detachedScope?: string; detachedGroupId?: string },
  gesture: () => unknown,
  settle: (drop: T) => void,
  drop: T,
): void {
  if (drop.cancelled || !drop.phys) return settle(drop);
  const asked = gesture();
  // The dragged popout, which a whole-window drag holds under the pointer.
  const source = `detached-${from.detachedScope}-${from.detachedGroupId}`;
  void Promise.all([
    drop.inMain ? covered(mainLabel, source) : false,
    popoutLabel ? covered(popoutLabel, source) : false,
  ]).then(([main, popout]) => {
    if (gesture() !== asked) return;
    settle({
      ...drop,
      inMain: drop.inMain && !main,
      overPopoutId: popout ? null : drop.overPopoutId,
    });
  });
}
