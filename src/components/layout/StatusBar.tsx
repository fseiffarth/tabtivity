import { memo, useEffect, useRef, useState } from "react";
import { Clock } from "../header/Clock";
import { StatusCluster } from "../header/StatusCluster";
import { headerWidthTier, orderedHeaderIds, type HeaderWidthTier } from "../../lib/headerPins";
import { useSettingsStore } from "../../stores/settings";
import { UntestedTag } from "../common/UntestedTag";
import { handleBarDrag } from "./barDrag";
import { StatusBarContext } from "./StatusBarContext";

/**
 * The window's bottom status bar. The top bar gives the project strip its whole
 * width, and everything else it used to carry lives down here: a side of icons at
 * either end, the active project's context in the middle and the clock last. Both
 * sides are a `StatusCluster` with a hide chevron of its own, and the user places
 * every icon freely on either (`HeaderSlot`: drag or right-click, saved as
 * `header_pins` / `header_order`). By default the machine state stands on the
 * left and the global apps on the right. Only the empty stretches between them
 * move the window.
 *
 * The right group keeps the `.header-right` class: every rule that sizes those
 * buttons and anchors their menus to the right edge applies here unchanged. The
 * cluster's wrapper is `.statusbar-machine`, whose menus open from their left
 * edge instead (shell.css). All of them open upward (`.app-statusbar`), and
 * the hover-close grace knows they do (`headerMenuCloseDelay`).
 *
 * It stays docked in the window's fullscreen mode, where the top bar hides.
 * Its own width decides how far its items fold (`headerWidthTier`): badges and
 * labels, then the clock, then the cluster.
 */
function StatusBarImpl() {
  const order = useSettingsStore((s) => s.settings?.header_order);
  const ref = useRef<HTMLElement>(null);
  const [widthTier, setWidthTier] = useState<HeaderWidthTier>(0);
  useEffect(() => {
    const bar = ref.current;
    if (!bar || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidthTier(headerWidthTier(entry.contentRect.width));
    });
    observer.observe(bar);
    return () => observer.disconnect();
  }, []);
  const hasApps = orderedHeaderIds("apps", order).length > 0;
  return (
    <footer ref={ref} className="app-statusbar" data-width-tier={widthTier} onMouseDown={handleBarDrag}>
      <div className="statusbar-left">
        <div className="header-right statusbar-machine no-drag">
          <StatusCluster narrow={widthTier >= 3} />
        </div>
        <span className="statusbar-divider" aria-hidden="true" />
        <div className="statusbar-context-wrap no-drag">
          <StatusBarContext />
          <UntestedTag id="statusBar.layout" />
          <UntestedTag id="statusBar.polish" />
        </div>
      </div>
      <div className="header-right no-drag">
        <StatusCluster side="apps" />
        {hasApps && <span className="statusbar-divider" aria-hidden="true" />}
        <Clock />
      </div>
    </footer>
  );
}

/** Memoised: no props, and it subscribes to what it shows itself. */
export const StatusBar = memo(StatusBarImpl);
