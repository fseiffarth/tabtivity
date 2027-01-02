import { useEffect, useRef, useState, type RefObject } from "react";
import { useT } from "../../lib/i18n";
import { useDragStore } from "../../stores/drag/drag";
import { ChevronLeftIcon, ChevronRightIcon } from "../common/icons/Icon";
import { UntestedTag } from "../common/UntestedTag";

/**
 * A chevron's hover while a drag is over it, so a dragged tab scrolls the strip.
 * The drag holds the pointer (capture, or WebKitGTK's implicit grab), so
 * `mouseenter` never fires: each move is hit-tested instead. While the strip
 * scrolls under a resting pointer the last move is replayed, so whoever owns the
 * drag re-reads the drop slot.
 */
function useDragHover(
  ref: RefObject<HTMLButtonElement | null>,
  dragging: boolean,
  onStart: () => void,
  onEnd: () => void,
): boolean {
  const [over, setOver] = useState(false);
  const callbacks = useRef({ onStart, onEnd });
  callbacks.current = { onStart, onEnd };
  useEffect(() => {
    const button = ref.current;
    if (!dragging || !button) return;
    const strip = button.parentElement?.querySelector<HTMLElement>(":scope > .tab-strip");
    let inside = false;
    let last: PointerEvent | null = null;
    const onMove = (ev: PointerEvent) => {
      last = ev;
      const r = button.getBoundingClientRect();
      const hit =
        ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom;
      if (hit === inside) return;
      inside = hit;
      setOver(hit);
      if (hit) callbacks.current.onStart();
      else callbacks.current.onEnd();
    };
    const replay = () => {
      if (!inside || !last) return;
      const { clientX, clientY, shiftKey, ctrlKey, altKey, metaKey, pointerId, buttons } = last;
      const Move = window.PointerEvent ?? window.MouseEvent;
      window.dispatchEvent(
        new Move("pointermove", { clientX, clientY, shiftKey, ctrlKey, altKey, metaKey, pointerId, buttons }),
      );
    };
    window.addEventListener("pointermove", onMove);
    strip?.addEventListener("scroll", replay);
    return () => {
      window.removeEventListener("pointermove", onMove);
      strip?.removeEventListener("scroll", replay);
      setOver(false);
      if (inside) callbacks.current.onEnd();
    };
  }, [ref, dragging]);
  return over;
}

/**
 * A scrolled tab strip's chevron (`TabBar`, `ScrollingTabStrip`): it scrolls
 * the strip, counts the tabs wholly hidden on its side, and turns amber while
 * one of them waits on a decision (`lib/tabs/stripOverflow`). Static: the
 * amber is a fill and a ring, nothing moves. Resting a dragged tab on it
 * scrolls like hovering it.
 */
export function StripChevron({
  dir,
  count,
  waiting,
  scrollTitle,
  onScroll,
  onHoverStart,
  onHoverEnd,
  dragging = false,
}: {
  dir: "left" | "right";
  count: number;
  waiting: boolean;
  /** The bar's own "Scroll tabs left/right" wording. */
  scrollTitle: string;
  onScroll: () => void;
  onHoverStart: () => void;
  onHoverEnd: () => void;
  /** A drag its owner keeps outside the drag store (the root console's). */
  dragging?: boolean;
}) {
  const t = useT();
  const ref = useRef<HTMLButtonElement>(null);
  const storeDrag = useDragStore((s) => s.drag !== null);
  const dragOver = useDragHover(ref, dragging || storeDrag, onHoverStart, onHoverEnd);
  const title = [
    scrollTitle,
    count > 0 ? t(dir === "left" ? "tabBar.hiddenLeft" : "tabBar.hiddenRight", { count }) : null,
    waiting ? t("tabBar.hiddenWaiting") : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <button
      ref={ref}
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
      {dragOver && <UntestedTag id="tabDrag.chevronScroll" />}
    </button>
  );
}
