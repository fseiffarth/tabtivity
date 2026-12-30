import { useEffect, useRef, useState, type ReactNode } from "react";
import { useSettingsStore } from "../../stores/settings";
import { useHeaderSlotsStore, type HeaderSlotsDrag } from "../../stores/headerSlots";
import { useHeaderHoverMenuStore } from "../../stores/headerHoverMenu";
import {
  HEADER_EXPANDED_KEY,
  headerGroupOf,
  isHeaderPinned,
  isHeaderReadout,
  orderedHeaderIds,
  moveHeaderItem,
  placedGroupOf,
  resetHeaderGroup,
  setHeaderPin,
  toggleHeaderPin,
  useHeaderPinDefaults,
  type HeaderGroup,
  type HeaderItemId,
} from "../../lib/headerPins";
import { useT } from "../../lib/i18n";
import { ContextMenuPortal } from "../common/ContextMenuPortal";
import { UntestedTag } from "../common/UntestedTag";

/** A right-click inside one of the item's own popovers or fields is theirs. */
const OWN_CONTEXT = ".tab-new-menu, .project-switcher-add-menu, .context-menu, input, textarea, [role='menu'], [role='dialog']";

/** Pointer travel before a press on an icon becomes a drag, so a click stays one. */
const DRAG_THRESHOLD = 5;

type Target = Omit<NonNullable<HeaderSlotsDrag>, "id">;

/** The side of the bar `x` belongs to: the nearer of the two ends. */
function sideAt(x: number): HTMLElement | null {
  const [a, b] = Array.from(document.querySelectorAll<HTMLElement>("[data-header-side]"))
    .map((el) => ({ el, r: el.getBoundingClientRect() }))
    .sort((p, q) => p.r.left - q.r.left);
  if (!a || !b) return a?.el ?? null;
  return x < (a.r.right + b.r.left) / 2 ? a.el : b.el;
}

const sideOf = (el: HTMLElement) => el.dataset.headerSide as HeaderGroup;

/** The slots of one side that have a box now, left to right, without `id`. */
function visibleSlots(side: HTMLElement, id: HeaderItemId) {
  return Array.from(side.querySelectorAll<HTMLElement>("[data-header-slot]"))
    .map((el) => ({
      id: el.dataset.headerSlot as HeaderItemId,
      pinned: el.dataset.pinned === "true",
      r: el.getBoundingClientRect(),
    }))
    .filter((sl) => sl.id !== id && sl.r.width > 0)
    .sort((p, q) => p.r.left - q.r.left);
}

/**
 * Where a drag at `x` would drop `id`: on the side of the bar the pointer is
 * nearer to, in front of the first icon whose middle is right of it, else at the
 * end. A side has two stretches — its pinned icons and, while its chevron is
 * open, its folded ones — and the icon dropped beside decides which one the drop
 * lands in: into the folded one it folds, out of it it pins. Between the two the
 * pointer picks the nearer side of the gap. A side with nothing showing takes
 * the icon as its only pinned one.
 */
function dropTarget(id: HeaderItemId, x: number): Target | null {
  const side = sideAt(x);
  if (!side) return null;
  const group = sideOf(side);
  const slots = visibleSlots(side, id);
  const place = (sl: (typeof slots)[number], before: boolean): Target => ({
    beforeId: before ? sl.id : null,
    afterId: before ? null : sl.id,
    group,
    pin: sl.pinned,
  });
  for (let i = 0; i < slots.length; i++) {
    const sl = slots[i];
    if (x >= sl.r.left + sl.r.width / 2) continue;
    const prev = slots[i - 1];
    if (prev && prev.pinned !== sl.pinned && x < (prev.r.right + sl.r.left) / 2) return place(prev, false);
    return place(sl, true);
  }
  return slots.length ? place(slots[slots.length - 1], false) : { beforeId: null, afterId: null, group, pin: true };
}

/**
 * A drag over a side's chevron folds the icon there, next to that chevron.
 * Collapsed, the folded stretch has no boxes to drop between, so the chevron is
 * the only way into it — and reaching it opens the stretch for the rest of the
 * drag (`foldPeek`), so the pointer can go on to a spot among the folded icons.
 */
function overFoldToggle(id: HeaderItemId, x: number): Target | null {
  for (const side of document.querySelectorAll<HTMLElement>("[data-header-side]")) {
    const r = side.querySelector(".status-cluster-toggle")?.getBoundingClientRect();
    if (!r || r.width === 0 || x < r.left || x > r.right) continue;
    const group = sideOf(side);
    const folded = visibleSlots(side, id).filter((sl) => !sl.pinned);
    return group === "status"
      ? { beforeId: null, afterId: folded[folded.length - 1]?.id ?? null, group, pin: false }
      : { beforeId: folded[0]?.id ?? null, afterId: null, group, pin: false };
  }
  return null;
}

/**
 * One status-bar icon and its place: on the left or the right side, pinned in
 * the bar or folded behind that side's chevron (`StatusCluster`). Right-clicking
 * the icon chooses both (`header_pins`, `header_order`; defaults in
 * `lib/headerPins`).
 *
 * Dragging an icon sideways puts it anywhere on either side, also among a side's
 * folded icons (it folds) or out of them (it pins). A chevron is its folded
 * stretch's door: a drag that reaches it opens the folded icons until the drag
 * ends, and a drop on it folds the icon (`overFoldToggle`). It is pointer-based
 * like the tab drag: HTML5 DnD is unreliable on WebKitGTK, and the release is
 * handled by a listener bound at pointerdown, the only kind that reliably sees
 * it there. While a drag runs the header's hover menus are held shut
 * (`headerHoverMenu.hold`): every icon it crosses has one.
 *
 * Folding is `display: none`, never unmounting, for the reason the cluster
 * gives: a folded readout keeps polling and a folded mail button keeps its
 * badge state, so unfolding is instant and the summary lamp stays honest.
 */
export function HeaderSlot({ id, children, narrow = false }: { id: HeaderItemId; children: ReactNode
  /** The bar's last width tier: folds a machine-state item even when pinned. */
  narrow?: boolean;
}) {
  const t = useT();
  const pins = useSettingsStore((s) => s.settings?.header_pins);
  const pinDefaults = useHeaderPinDefaults();
  const order = useSettingsStore((s) => s.settings?.header_order);
  const group = placedGroupOf(id, order);
  const expanded = useSettingsStore((s) => s.settings?.[HEADER_EXPANDED_KEY[group]] ?? false);
  const updateSettings = useSettingsStore((s) => s.updateSettings);
  const dragInfo = useHeaderSlotsStore((s) => s.drag);
  const foldPeek = useHeaderSlotsStore((s) => s.foldPeek === group);
  const setPresent = useHeaderSlotsStore((s) => s.setPresent);
  const ref = useRef<HTMLSpanElement | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const pinned = isHeaderPinned(pins, id, pinDefaults);
  const otherSide: HeaderGroup = group === "status" ? "apps" : "status";
  const dragging = dragInfo?.id === id;
  const dropHere = dragInfo != null && dragInfo.id !== id && dragInfo.beforeId === id;
  const dropEnd = dragInfo != null && dragInfo.id !== id && dragInfo.afterId === id;

  const onPointerDown = (e: React.PointerEvent<HTMLSpanElement>) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest(OWN_CONTEXT)) return;
    const startX = e.clientX;
    const startY = e.clientY;
    let engaged = false;
    const { setDrag, setFoldPeek } = useHeaderSlotsStore.getState();
    const { hold } = useHeaderHoverMenuStore.getState();
    const move = (ev: PointerEvent) => {
      if (!engaged && Math.hypot(ev.clientX - startX, ev.clientY - startY) < DRAG_THRESHOLD) return;
      if (!engaged) {
        hold(true);
        document.documentElement.dataset.headerDrag = "";
      }
      engaged = true;
      ev.preventDefault();
      const fold = overFoldToggle(id, ev.clientX);
      if (fold) setFoldPeek(fold.group);
      const target = fold ?? dropTarget(id, ev.clientX);
      setDrag(target && { id, ...target });
    };
    const end = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      const drop = useHeaderSlotsStore.getState().drag;
      setDrag(null);
      setFoldPeek(null);
      if (!engaged) return;
      hold(false);
      delete document.documentElement.dataset.headerDrag;
      // The release after a drag is not a click on the icon under it.
      const swallow = (c: MouseEvent) => c.stopPropagation();
      window.addEventListener("click", swallow, { capture: true, once: true });
      setTimeout(() => window.removeEventListener("click", swallow, true), 0);
      if (ev.type === "pointercancel" || !drop) return;
      const nextPins = setHeaderPin(pins, id, drop.pin, pinDefaults);
      void updateSettings({
        header_order: moveHeaderItem(order, id, drop.beforeId, drop.group),
        ...(isHeaderPinned(pins, id, pinDefaults) !== drop.pin && { header_pins: nextPins }),
      });
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  };

  // Whether the item drew anything: the wrapper is empty when its feature is off.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const sync = () => setPresent(id, el.childElementCount > 0);
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(el, { childList: true });
    return () => {
      observer.disconnect();
      setPresent(id, false);
    };
  }, [id, setPresent]);

  return (
    <>
      <span
        ref={ref}
        className="header-slot"
        data-header-slot={id}
        data-pinned={pinned}
        data-readout={isHeaderReadout(id) || undefined}
        data-folded={pinned ? narrow && headerGroupOf(id) === "status" : narrow || (!expanded && !foldPeek)}
        data-dragging={dragging || undefined}
        data-drop={dropHere ? "before" : dropEnd ? "after" : undefined}
        onPointerDown={onPointerDown}
        onContextMenu={(e) => {
          if (e.defaultPrevented || (e.target as HTMLElement).closest(OWN_CONTEXT)) return;
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY });
        }}
      >
        {children}
      </span>
      {menu && (
        <ContextMenuPortal x={menu.x} y={menu.y} onClose={() => setMenu(null)}>
          <div className="context-menu-group">
            <div className="context-menu-group-label">{t(`headerPins.item.${id}` as "headerPins.item.mail")}</div>
            <button
              className="untested"
              onClick={() => {
                setMenu(null);
                void updateSettings({ header_pins: toggleHeaderPin(pins, id, pinDefaults) });
              }}
            >
              {pinned ? t("headerPins.fold") : t("headerPins.pin")}
              <UntestedTag id="headerPins.menu" />
            </button>
            <button
              className="untested"
              onClick={() => {
                setMenu(null);
                // Next to the middle of the bar, the end the icon came from.
                const first = otherSide === "apps" ? orderedHeaderIds("apps", order)[0] ?? null : null;
                void updateSettings({ header_order: moveHeaderItem(order, id, first, otherSide) });
              }}
            >
              {otherSide === "apps" ? t("headerPins.moveRight") : t("headerPins.moveLeft")}
              <UntestedTag id="headerPins.sides" />
            </button>
            {resetHeaderGroup(order, group).length !== (order ?? []).length && (
              <button
                className="untested"
                onClick={() => {
                  setMenu(null);
                  void updateSettings({ header_order: resetHeaderGroup(order, group) });
                }}
              >
                {t("headerPins.resetOrder")}
                <UntestedTag id="headerOrder.menu" />
              </button>
            )}
          </div>
        </ContextMenuPortal>
      )}
    </>
  );
}
