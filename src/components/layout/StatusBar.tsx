import { memo, useEffect, useRef, useState } from "react";
import { Clock } from "../header/Clock";
import { StatusCluster } from "../header/StatusCluster";
import { HeaderSlot } from "../header/HeaderSlot";
import { APP_ICONS } from "../header/appIcons";
import { headerWidthTier, isHeaderPinned, orderedHeaderIds, useHeaderPinDefaults, type HeaderWidthTier } from "../../lib/headerPins";
import { useSettingsStore } from "../../stores/settings";
import { UntestedTag } from "../common/UntestedTag";
import { handleBarDrag } from "./barDrag";
import { StatusBarContext } from "./StatusBarContext";

/**
 * The window's bottom status bar. The top bar gives the project strip its whole
 * width, and everything else it used to carry lives down here: the active
 * project's context on the left, then the global apps and menus (each still a
 * `HeaderSlot` — pin, fold, drag to reorder, saved as `header_pins` /
 * `header_order`), the machine-state cluster and the clock on the right.
 *
 * The right group keeps the `.header-right` class: every rule that sizes those
 * buttons and anchors their menus to the right edge applies here unchanged.
 * The menus open upward (`.app-statusbar`, shell.css), and the hover-close
 * grace knows they do (`headerMenuCloseDelay`).
 *
 * It stays docked in the window's fullscreen mode, where the top bar hides.
 * Its own width decides how far its items fold (`headerWidthTier`): badges,
 * then the clock, then the cluster.
 */
function StatusBarImpl() {
  const order = useSettingsStore((s) => s.settings?.header_order);
  const pins = useSettingsStore((s) => s.settings?.header_pins);
  const pinDefaults = useHeaderPinDefaults();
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
  return (
    <footer ref={ref} className="app-statusbar" data-width-tier={widthTier} onMouseDown={handleBarDrag}>
      <div className="statusbar-left no-drag">
        <StatusBarContext />
        <UntestedTag id="statusBar.layout" />
      </div>
      <div className="header-right no-drag">
        {orderedHeaderIds("apps", order)
          .filter((id) => isHeaderPinned(pins, id, pinDefaults))
          .map((id) => (
            <HeaderSlot key={id} id={id}>
              {APP_ICONS[id]}
            </HeaderSlot>
          ))}
        <span className="header-right-gap" aria-hidden="true" />
        <StatusCluster narrow={widthTier >= 3} />
        <Clock />
      </div>
    </footer>
  );
}

/** Memoised: no props, and it subscribes to what it shows itself. */
export const StatusBar = memo(StatusBarImpl);
