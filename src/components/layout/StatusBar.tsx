import { Fragment, memo, useEffect, useRef, useState } from "react";
import { Clock } from "../header/Clock";
import { StatusCluster } from "../header/StatusCluster";
import { HeaderSlot } from "../header/HeaderSlot";
import { APP_ICONS } from "../header/appIcons";
import {
  headerWidthTier,
  isHeaderPinned,
  orderedHeaderIds,
  useHeaderPinDefaults,
  type HeaderItemId,
  type HeaderWidthTier,
} from "../../lib/headerPins";
import { useSettingsStore } from "../../stores/settings";
import { UntestedTag } from "../common/UntestedTag";
import { handleBarDrag } from "./barDrag";
import { StatusBarContext } from "./StatusBarContext";

/** The apps that open a whole view of your own data (mail, calendar, to-do):
 *  a hairline parts them from the menus after them. */
const VIEW_APPS: ReadonlySet<HeaderItemId> = new Set(["mail", "calendar", "todo"]);

/**
 * The window's bottom status bar. The top bar gives the project strip its whole
 * width, and everything else it used to carry lives down here, read left to
 * right: the machine state (the cluster that ends in the chevron), a hairline,
 * the active project's context; then, at the right end, the global apps and
 * menus (each still a `HeaderSlot` — pin, fold, drag to reorder, saved as
 * `header_pins` / `header_order`), mail · calendar · to-do parted from the rest
 * by a hairline, and the clock last. Only the empty stretch between the two
 * ends moves the window.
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
  const apps = orderedHeaderIds("apps", order).filter((id) => isHeaderPinned(pins, id, pinDefaults));
  // One hairline, where the leading run of view apps ends (wherever the user
  // dragged them, only the first change counts).
  const split = apps.findIndex((id, i) => i > 0 && VIEW_APPS.has(apps[i - 1]) && !VIEW_APPS.has(id));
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
        </div>
      </div>
      <div className="header-right no-drag">
        {apps.map((id, i) => (
          <Fragment key={id}>
            {i === split && <span className="statusbar-divider" aria-hidden="true" />}
            <HeaderSlot id={id}>{APP_ICONS[id]}</HeaderSlot>
          </Fragment>
        ))}
        <Clock />
      </div>
    </footer>
  );
}

/** Memoised: no props, and it subscribes to what it shows itself. */
export const StatusBar = memo(StatusBarImpl);
