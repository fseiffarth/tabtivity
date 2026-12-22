/**
 * The clip between two slides, in the editor's rail: its own framed row under
 * the slide it follows (`DeckRailClip`), and the three ways to put a clip there
 * (`useRailClips`) —
 *
 *  - drag a clip's row onto another slide: it plays after that one (a clip
 *    already there changes places with it);
 *  - drag a GIF or a video out of the file tree onto a slide
 *    (`lib/files/fileDropZones`: that drag is pointer-driven and the panes do
 *    not see it, so the rail answers from its own rectangles);
 *  - drop one from the system's file manager (HTML5 drop on the rail).
 *
 * A drop on a slide means "after this slide", and so does one on the gap or the
 * clip row below it. The hook only finds the slide and reports; `DeckView`
 * makes the edit.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type React from "react";
import { type Interstitial, isClipPath, isVideoInterstitial } from "../../../lib/viewers/deck/model";
import { basename } from "../../../lib/paths";
import { useT } from "../../../lib/i18n";
import { CloseIcon, PlayIcon } from "../../common/icons/Icon";
import { registerFileDropZone } from "../../../lib/files/fileDropZones";
import { isExternalFileDrag, parseDroppedFilePaths, takeDroppedPaths } from "../../../lib/files/droppedFiles";
import { isMacApp } from "../../../lib/window/macApp";
import { bindDragRelease, dragPlatform } from "../../../lib/window/dragPlatform";

/** Marks a slide's thumbnail in the rail with its slide id: what a drop is measured against. */
export const RAIL_SLIDE_ATTR = "data-rail-slide";

/** Pointer travel before a press on a clip row is a drag, not a click. */
const DRAG_SLOP_PX = 4;
/** How near the rail's top or bottom edge a drag scrolls it, and how fast. */
const SCROLL_EDGE_PX = 28;
const SCROLL_STEP_PX = 9;

/** The slide a drop at this point belongs to: the last one that starts above it. */
export function railSlideAt(rail: HTMLElement | null, x: number, y: number): string | null {
  if (!rail) return null;
  const r = rail.getBoundingClientRect();
  if (x < r.left || x > r.right || y < r.top || y > r.bottom) return null;
  let hit: string | null = null;
  for (const el of rail.querySelectorAll<HTMLElement>(`[${RAIL_SLIDE_ATTR}]`)) {
    if (el.getBoundingClientRect().top > y) break;
    hit = el.getAttribute(RAIL_SLIDE_ATTR);
  }
  return hit;
}

export interface RailClipsOptions {
  railRef: React.RefObject<HTMLDivElement | null>;
  /** False while the deck cannot be dropped on (hidden pane, no deck yet). */
  enabled: boolean;
  /** A file was dropped for the slide: `path` is absolute. */
  onFile: (slideId: string, path: string) => void;
  /** Files were dropped, none of them a GIF or a video. */
  onRefused: (path: string) => void;
  /** The clip after `fromId` was dropped on slide `toId`. */
  onMove: (fromId: string, toId: string) => void;
  /** A clip row was clicked (pressed and released in place). */
  onOpen: (slideId: string) => void;
}

export interface RailClips {
  /** The slide a drag is over: its thumbnail shows where the clip will play. */
  dropTarget: string | null;
  /** The clip row being dragged, and how far it has travelled down the rail. */
  drag: { fromId: string; dy: number } | null;
  /** `onPointerDown` of the clip row of slide `slideId`. */
  startDrag: (e: React.PointerEvent, slideId: string) => void;
  /** Spread on the rail: the system file manager's drop. */
  railDropProps: {
    onDragOver: (e: React.DragEvent) => void;
    onDragLeave: (e: React.DragEvent) => void;
    onDrop: (e: React.DragEvent) => void;
  };
}

export function useRailClips({ railRef, enabled, onFile, onRefused, onMove, onOpen }: RailClipsOptions): RailClips {
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [drag, setDrag] = useState<{ fromId: string; dy: number } | null>(null);
  const handlers = useRef({ onFile, onRefused, onMove, onOpen });
  handlers.current = { onFile, onRefused, onMove, onOpen };
  /** Ends the row drag in progress, if any (unmount). */
  const endDrag = useRef<(() => void) | null>(null);
  useEffect(() => () => endDrag.current?.(), []);

  const dropFiles = useCallback((slideId: string, paths: readonly string[]) => {
    const clip = paths.find(isClipPath);
    if (clip) handlers.current.onFile(slideId, clip);
    else if (paths.length > 0) handlers.current.onRefused(paths[0]);
  }, []);

  // The file tree's drag.
  useEffect(() => {
    if (!enabled) return;
    return registerFileDropZone({
      hit: (x, y, paths) => (paths.some(isClipPath) ? railSlideAt(railRef.current, x, y) : null),
      hover: setDropTarget,
      drop: dropFiles,
    });
  }, [enabled, railRef, dropFiles]);

  const startDrag = useCallback(
    (e: React.PointerEvent, fromId: string) => {
      if (e.button !== 0 || endDrag.current) return;
      // No text selection or image drag starts under the moving pointer.
      e.preventDefault();
      const row = e.currentTarget as HTMLElement;
      const pointerId = e.pointerId;
      const rail = railRef.current;
      const startX = e.clientX;
      const startY = e.clientY;
      const startScroll = rail?.scrollTop ?? 0;
      let last = { x: startX, y: startY };
      let moved = false;
      let target: string | null = null;
      let scroller = 0;
      if (dragPlatform.needsPointerCapture) {
        try {
          row.setPointerCapture(pointerId);
        } catch {
          /* the press is already over */
        }
      }

      const update = () => {
        target = railSlideAt(rail, last.x, last.y);
        setDrag({ fromId, dy: last.y - startY + ((rail?.scrollTop ?? 0) - startScroll) });
        setDropTarget(target === fromId ? null : target);
      };
      /** Near the rail's top or bottom edge the rail scrolls under a still pointer. */
      const scrollBy = (): number => {
        if (!rail) return 0;
        const r = rail.getBoundingClientRect();
        if (last.y < r.top + SCROLL_EDGE_PX) return -SCROLL_STEP_PX;
        if (last.y > r.bottom - SCROLL_EDGE_PX) return SCROLL_STEP_PX;
        return 0;
      };
      const onPointerMove = (ev: PointerEvent) => {
        last = { x: ev.clientX, y: ev.clientY };
        if (!moved && Math.hypot(last.x - startX, last.y - startY) < DRAG_SLOP_PX) return;
        moved = true;
        update();
        if (scrollBy() !== 0 && !scroller) {
          scroller = window.setInterval(() => {
            const step = scrollBy();
            if (!rail || step === 0) {
              window.clearInterval(scroller);
              scroller = 0;
              return;
            }
            rail.scrollTop += step;
            update();
          }, 16);
        }
      };
      const end = () => {
        endDrag.current = null;
        window.removeEventListener("pointermove", onPointerMove);
        unbind();
        if (scroller) window.clearInterval(scroller);
        if (dragPlatform.needsPointerCapture) {
          try {
            row.releasePointerCapture(pointerId);
          } catch {
            /* already released */
          }
        }
        setDrag(null);
        setDropTarget(null);
      };
      const unbind = bindDragRelease({
        onCommit: () => {
          end();
          if (!moved) handlers.current.onOpen(fromId);
          else if (target && target !== fromId) handlers.current.onMove(fromId, target);
        },
        onAbort: end,
      });
      window.addEventListener("pointermove", onPointerMove);
      endDrag.current = end;
    },
    [railRef],
  );

  // The system file manager's drag: an ordinary HTML5 drop.
  const onDragOver = useCallback(
    (e: React.DragEvent) => {
      if (!enabled || !isExternalFileDrag(e.dataTransfer)) return;
      const id = railSlideAt(railRef.current, e.clientX, e.clientY);
      setDropTarget(id);
      if (!id) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
    },
    [enabled, railRef],
  );
  const onDragLeave = useCallback((e: React.DragEvent) => {
    const to = e.relatedTarget;
    if (to instanceof Node && e.currentTarget.contains(to)) return;
    setDropTarget(null);
  }, []);
  const onDrop = useCallback(
    (e: React.DragEvent) => {
      setDropTarget(null);
      if (!enabled || !isExternalFileDrag(e.dataTransfer)) return;
      const id = railSlideAt(railRef.current, e.clientX, e.clientY);
      if (!id) return;
      e.preventDefault();
      e.stopPropagation();
      const paths = parseDroppedFilePaths(e.dataTransfer);
      if (isMacApp() && paths.length === 0) void takeDroppedPaths().then((taken) => dropFiles(id, taken));
      else dropFiles(id, paths);
    },
    [enabled, railRef, dropFiles],
  );

  return { dropTarget, drag, startDrag, railDropProps: { onDragOver, onDragLeave, onDrop } };
}

export interface DeckRailClipProps {
  clip: Interstitial;
  /** Its slide is the one on the stage. */
  active: boolean;
  /** This computer cannot play it (`DeckView.clipUnplayable`). */
  unplayable: boolean;
  /** Being dragged: how far down the rail, in px; null = at rest. */
  dragDy: number | null;
  onPointerDown: (e: React.PointerEvent) => void;
  /** Enter or Space on the row (a click is the hook's `onOpen`). */
  onOpen: () => void;
  onRemove: () => void;
}

/** The clip's row in the rail, under the slide it plays after. */
export function DeckRailClip({ clip, active, unplayable, dragDy, onPointerDown, onOpen, onRemove }: DeckRailClipProps) {
  const t = useT();
  const video = isVideoInterstitial(clip);
  const name = basename(clip.src) || clip.src;
  const title = unplayable
    ? t("deckAnimate.videoCantPlay")
    : t(video ? "deckView.clipRowVideoTitle" : "deckView.clipRowGifTitle", { name });
  return (
    <div
      className={`deck-rail-clip${active ? " active" : ""}${unplayable ? " is-unplayable" : ""}${
        dragDy != null ? " is-dragging" : ""
      }`}
      role="button"
      tabIndex={0}
      title={title}
      aria-label={title}
      style={dragDy != null ? { transform: `translateY(${dragDy}px)` } : undefined}
      onPointerDown={onPointerDown}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen();
        }
      }}
    >
      <PlayIcon />
      <span className="deck-rail-clip-name">{name}</span>
      <button
        className="deck-rail-clip-x"
        title={t("deckView.clipRowRemoveTitle")}
        aria-label={t("deckView.clipRowRemoveTitle")}
        // The row's press starts a drag; this one is only a button.
        onPointerDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          onRemove();
        }}
      >
        <CloseIcon />
      </button>
    </div>
  );
}
