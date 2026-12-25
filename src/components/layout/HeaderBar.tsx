import { memo, useEffect, useRef, useState } from "react";
import { IS_MAC } from "../../lib/platform";
import { useFullscreenMode } from "../../lib/window/fullscreenMode";
import { useHeaderHoverMenuStore } from "../../stores/headerHoverMenu";
import { WindowControls } from "../header/WindowControls";
import { NeedYouButton } from "../header/NeedYouButton";
import { headerWidthTier, type HeaderWidthTier } from "../../lib/headerPins";
import { useSettingsStore } from "../../stores/settings";
import { useT } from "../../lib/i18n";
import { ProjectSwitcher } from "./ProjectSwitcher";
import { handleBarDrag } from "./barDrag";

/** How long the fullscreen bar stays down after the pointer leaves it. */
const AUTOHIDE_LEAVE_MS = 450;
/** Something in the bar still needs it open: the pointer is on it, or a menu
 *  dropped out of it (hover menu or a click-opened one). */
function barBusy(header: HTMLElement | null): boolean {
  if (!header) return false;
  return (
    header.matches(":hover") ||
    useHeaderHoverMenuStore.getState().openId !== null ||
    header.querySelector("[role='menu'], .tab-new-menu, .project-switcher-add-menu") !== null
  );
}

function HeaderBarImpl() {
  // In the window's own fullscreen mode the bar steps out of the layout (the
  // content takes the whole screen) and slides down while the pointer is at the
  // top edge. Windowed, it is the ordinary always-visible bar.
  const inFullscreen = useFullscreenMode((s) => s.on);
  // Pinned (Settings `header_fullscreen_pinned`, the bar's own pin button): the
  // bar stays an ordinary docked bar in fullscreen too.
  const pinned = useSettingsStore((s) => s.settings?.header_fullscreen_pinned ?? false);
  const updateSettings = useSettingsStore((s) => s.updateSettings);
  const fullscreen = inFullscreen && !pinned;
  const t = useT();
  const [revealed, setRevealed] = useState(false);
  const hideTimer = useRef<number | null>(null);
  const clearHide = () => {
    if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
    hideTimer.current = null;
  };
  const reveal = () => {
    clearHide();
    setRevealed(true);
  };
  const scheduleHide = () => {
    clearHide();
    hideTimer.current = window.setTimeout(() => {
      hideTimer.current = null;
      // Busy (a menu is open, the pointer came back): look again shortly.
      if (barBusy(headerRef.current)) scheduleHide();
      else setRevealed(false);
    }, AUTOHIDE_LEAVE_MS);
  };
  // The pointer at the top edge brings the bar down. Not while steering has
  // hidden the pointer (`data-steer-pointer`): a pointer parked up there gets
  // mouse events from the engine whenever a steering key changes what lies
  // under it, and the bar would drop over the tab strip on a tab switch. A
  // real move clears the flag (SteeringLegend, capture phase, before this),
  // so moving there still reveals — hence onMouseMove as well.
  const revealFromEdge = () => {
    if (document.documentElement.dataset.steerPointer === "hidden") return;
    reveal();
    scheduleHide();
  };
  useEffect(() => {
    if (!fullscreen) {
      clearHide();
      setRevealed(false);
    }
    return clearHide;
  }, [fullscreen]);
  const headerRef = useRef<HTMLElement>(null);
  const [widthTier, setWidthTier] = useState<HeaderWidthTier>(0);
  // The bar gives way by its own width (`headerWidthTier`): the project strip's
  // box pills (`boxPillBudget`) through its prop. The apps, menus and machine
  // state fold by the bottom status bar's own width (`StatusBar`).
  useEffect(() => {
    const header = headerRef.current;
    if (!header || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidthTier(headerWidthTier(entry.contentRect.width));
    });
    observer.observe(header);
    return () => observer.disconnect();
  }, []);
  // (A `workspace_info` fetch whose answer was discarded, and a
  // `workspace-changed` listener unsubscribed the moment it resolved, used to
  // sit here. What the workspace backend can do is now said in Settings →
  // Layout, from `workspace_capabilities`.)

  return (
    <>
    {fullscreen && !revealed && (
      <div className="header-hotzone" aria-hidden="true" onMouseEnter={revealFromEdge} onMouseMove={revealFromEdge} />
    )}
    <header
      ref={headerRef}
      className={`app-header${IS_MAC ? " is-mac" : ""}${
        fullscreen ? ` is-autohide${revealed ? " is-revealed" : ""}` : ""
      }`}
      data-width-tier={widthTier}
      onMouseDown={handleBarDrag}
      onMouseEnter={fullscreen ? reveal : undefined}
      onMouseLeave={fullscreen ? scheduleHide : undefined}
    >
      {/* The bar opens on the project strip itself: its leading box chip is the
          leftmost thing in the window. Its Tabtivity logo is the window's move
          handle (the ⠿ grip that stood ahead of it is gone; every empty
          stretch of the bar still drags too) and its ▾ opens the root/box
          list on hover.
          The bar is the project strip and nothing else. It used to carry the
          global buttons, the machine-state cluster and the clock as well, which
          made the one elastic thing in the whole bar (the pill strip) share its
          track with a dozen fixed-width controls. Those live in the bottom
          status bar now (`StatusBar`). */}
      <div className="header-center no-drag">
        <ProjectSwitcher open widthTier={widthTier} />
      </div>
      {/* Lantern: what waits on the user, merged into this bar. */}
      <NeedYouButton />
      {/* Right of the strip: only the window's own controls. The global apps
          and menus, the machine-state cluster and the clock moved to the
          bottom status bar (`StatusBar`), so the project strip has the whole
          width of the bar. */}
      <div className="header-wm no-drag">
        <span className="project-switcher-separator" aria-hidden="true" />
        {inFullscreen && (
          <button
            className="wm-btn wm-pin"
            onClick={() => void updateSettings({ header_fullscreen_pinned: !pinned })}
            title={t(pinned ? "header.unpinFullscreen" : "header.pinFullscreen")}
            aria-label={t(pinned ? "header.unpinFullscreen" : "header.pinFullscreen")}
            aria-pressed={pinned}
          />
        )}
        <WindowControls />
      </div>
    </header>
    </>
  );
}

/** Memoised: it takes no props, so the shell's own re-renders (a panel resize,
 *  a toast) no longer run the whole bar and every project pill with it. What
 *  the bar shows it subscribes to itself. */
export const HeaderBar = memo(HeaderBarImpl);
