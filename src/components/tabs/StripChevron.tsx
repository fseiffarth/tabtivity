import { useT } from "../../lib/i18n";
import { ChevronLeftIcon, ChevronRightIcon } from "../common/icons/Icon";

/**
 * A scrolled tab strip's chevron (`TabBar`, `ScrollingTabStrip`): it scrolls
 * the strip, counts the tabs wholly hidden on its side, and turns amber while
 * one of them waits on a decision (`lib/tabs/stripOverflow`). Static: the
 * amber is a fill and a ring, nothing moves.
 */
export function StripChevron({
  dir,
  count,
  waiting,
  scrollTitle,
  onScroll,
  onHoverStart,
  onHoverEnd,
}: {
  dir: "left" | "right";
  count: number;
  waiting: boolean;
  /** The bar's own "Scroll tabs left/right" wording. */
  scrollTitle: string;
  onScroll: () => void;
  onHoverStart: () => void;
  onHoverEnd: () => void;
}) {
  const t = useT();
  const title = [
    scrollTitle,
    count > 0 ? t(dir === "left" ? "tabBar.hiddenLeft" : "tabBar.hiddenRight", { count }) : null,
    waiting ? t("tabBar.hiddenWaiting") : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <button
      type="button"
      className={`tab-scroll-btn ${dir}${count > 0 ? " counted" : ""}${waiting ? " waiting" : ""}`}
      title={title}
      aria-label={title}
      // Keep the chevron out of the bar's move-drag and tab pointer flow.
      onPointerDown={(e) => e.stopPropagation()}
      onMouseEnter={onHoverStart}
      onMouseLeave={onHoverEnd}
      onClick={onScroll}
    >
      {dir === "left" && <ChevronLeftIcon />}
      {count > 0 && <span className="tab-scroll-count">{count}</span>}
      {dir === "right" && <ChevronRightIcon />}
    </button>
  );
}
