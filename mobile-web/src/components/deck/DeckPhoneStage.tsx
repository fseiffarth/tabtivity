import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { DeckObjectView } from "../../../../src/components/embed/deck/DeckObjectView";
import { slidePageBox, type Deck, type DeckObject, type Slide } from "../../../../src/lib/viewers/deck/model";
import type { Picture } from "../../markup/useSealedPdfFrame";
import {
  canResize, dragged, fitPage, hitTest, hitsHandle, isDoubleTap, isTap, resized, toFraction,
  type PageSize, type Point, type TapSample,
} from "./deckTouch";

/** The base page's bitmap, drawn onto a canvas that fills the page box. */
function Plate({ picture }: { picture: Picture | undefined }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    // A dropped picture hands its backing store back at once (Safari counts it).
    element.width = picture?.bitmap.width ?? 0;
    element.height = picture?.bitmap.height ?? 0;
    if (picture) element.getContext("2d")?.drawImage(picture.bitmap, 0, 0);
  }, [picture]);
  useEffect(() => () => {
    const element = canvas.current;
    if (element) { element.width = 0; element.height = 0; }
  }, []);
  return <canvas ref={canvas} className="deck-phone-plate" aria-hidden="true" />;
}

type Gesture = {
  id: number;
  mode: "move" | "resize" | "none";
  /** The object under the finger when it went down, as it was. */
  object: DeckObject | null;
  startClient: Point;
  startAt: number;
  moved: boolean;
};

/**
 * One slide: the base plate with the deck's objects drawn over it
 * (`DeckObjectView`, as the desktop's stage does) and a finger's gestures on
 * top — tap selects, drag moves, the corner handle resizes, a double tap on
 * text opens its words. A drag previews live and is handed up once, on lift,
 * as one edit. The page is the largest of the slide's box that fits.
 */
export function DeckPhoneStage({ deck, slide, plate, plateNote, assetUrls, selectedId, readOnly, onSelect, onCommit, onEditText, onPageWidth }: {
  deck: Deck;
  slide: Slide;
  plate: Picture | undefined;
  /** A line over a blank plate: why there is none. */
  plateNote: string | null;
  /** Each image's `src` as the deck wrote it → where its bytes load from. */
  assetUrls: Record<string, string>;
  selectedId: string | null;
  readOnly: boolean;
  onSelect: (id: string | null) => void;
  /** An object moved or resized; the new value. */
  onCommit: (next: DeckObject) => void;
  onEditText: (id: string) => void;
  /** The page's drawn width in CSS px, for the plate's resolution. */
  onPageWidth: (cssWidth: number) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const page = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState<PageSize>({ w: 0, h: 0 });
  const box = slidePageBox(deck, slide);
  const size = fitPage(box.width / box.height, room.w, room.h);
  const pointScale = box.width > 0 ? size.w / box.width : 1;

  useLayoutEffect(() => {
    const element = host.current;
    if (!element) return;
    const measure = () => { const r = element.getBoundingClientRect(); setRoom({ w: r.width, h: r.height }); };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => { if (size.w > 0) onPageWidth(size.w); }, [size.w, onPageWidth]);

  /** The object as the finger now has it, while a drag is under way. */
  const [live, setLiveState] = useState<DeckObject | null>(null);
  // Pointer events can outrun a render: the lift reads the drag from here.
  const liveRef = useRef<DeckObject | null>(null);
  const setLive = (next: DeckObject | null) => { liveRef.current = next; setLiveState(next); };
  const gesture = useRef<Gesture | null>(null);
  const lastTap = useRef<TapSample | null>(null);

  const pointAt = (event: PointerEvent): Point => toFraction(event.clientX, event.clientY, page.current?.getBoundingClientRect() ?? { left: 0, top: 0, width: size.w, height: size.h });

  const onPointerDown = (event: PointerEvent) => {
    if (gesture.current) return;
    const p = pointAt(event);
    const selected = slide.objects.find((o) => o.id === selectedId);
    let mode: Gesture["mode"] = "none";
    let object: DeckObject | null = null;
    if (!readOnly && selected && hitsHandle(selected, p, size)) {
      mode = "resize"; object = selected;
    } else {
      object = hitTest(slide.objects, p, size);
      if (object && !readOnly && !object.locked) mode = "move";
    }
    onSelect(object?.id ?? null);
    event.currentTarget.setPointerCapture?.(event.pointerId);
    gesture.current = { id: event.pointerId, mode, object, startClient: { x: event.clientX, y: event.clientY }, startAt: event.timeStamp, moved: false };
  };
  const onPointerMove = (event: PointerEvent) => {
    const g = gesture.current;
    if (!g || g.id !== event.pointerId || g.mode === "none" || !g.object) return;
    const dxPx = event.clientX - g.startClient.x;
    const dyPx = event.clientY - g.startClient.y;
    if (!g.moved && isTap(Math.hypot(dxPx, dyPx), 0)) return;
    g.moved = true;
    const dx = dxPx / (size.w || 1);
    const dy = dyPx / (size.h || 1);
    setLive(g.mode === "move" ? dragged(g.object, dx, dy) : resized(g.object, dx, dy, size));
  };
  const onPointerUp = (event: PointerEvent) => {
    const g = gesture.current;
    if (!g || g.id !== event.pointerId) return;
    gesture.current = null;
    const final = liveRef.current;
    setLive(null);
    if (event.type === "pointercancel") return;
    if (g.moved && final) { onCommit(final); return; }
    const travel = Math.hypot(event.clientX - g.startClient.x, event.clientY - g.startClient.y);
    if (!isTap(travel, event.timeStamp - g.startAt)) return;
    const tap = { at: event.timeStamp, x: event.clientX, y: event.clientY };
    if (isDoubleTap(lastTap.current, tap) && g.object?.kind === "text" && !readOnly && !g.object.locked) {
      lastTap.current = null;
      onEditText(g.object.id);
    } else {
      lastTap.current = tap;
    }
  };

  const shown = (o: DeckObject) => (live && live.id === o.id ? live : o);
  const selected = slide.objects.find((o) => o.id === selectedId);
  const picked = selected ? shown(selected) : null;

  return <div ref={host} className="deck-phone-stage">
    {size.w > 0 && <div ref={page} className="deck-phone-page" style={{ width: size.w, height: size.h }}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}>
      <Plate picture={plate} />
      {slide.objects.map((o) => o.hidden ? null : <DeckObjectView key={o.id} obj={shown(o)} pageW={size.w} pageH={size.h} pointScale={pointScale}
        assetUrl={o.kind === "image" ? assetUrls[o.src] : undefined} metrics={null} selected={o.id === selectedId} />)}
      {picked && !readOnly && canResize(picked) && <span className="deck-phone-handle" aria-hidden="true"
        style={{ left: (picked.x + picked.w) * size.w, top: (picked.y + picked.h) * size.h }} />}
      {plateNote && !plate && <span className="deck-phone-note">{plateNote}</span>}
    </div>}
  </div>;
}
