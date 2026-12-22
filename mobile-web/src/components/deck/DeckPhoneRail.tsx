import { useEffect, useRef, useState } from "react";
import { useT } from "../../../../src/lib/i18n";
import type { Deck, Slide } from "../../../../src/lib/viewers/deck/model";
import { slideLabel } from "./deckOps";

/**
 * One slide's tile: the base page's small picture (asked of the sealed frame
 * only once the tile is on screen, drawn and handed back at once) with its
 * number, and the first line of its text beneath — a tile whose plate is not
 * there is just the number and that line.
 */
function Tile({ slide, index, current, ready, thumb, onPick }: {
  slide: Slide;
  index: number;
  current: boolean;
  /** The frame has opened the document: pictures may be asked for. */
  ready: boolean;
  thumb: (page: number) => Promise<ImageBitmap | null>;
  onPick: () => void;
}) {
  const t = useT();
  const button = useRef<HTMLButtonElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [visible, setVisible] = useState(typeof IntersectionObserver === "undefined");
  const [drawn, setDrawn] = useState(false);
  const page = slide.anchor.page;

  useEffect(() => {
    const element = button.current;
    if (!element || visible || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) setVisible(true); }, { rootMargin: "120px" });
    observer.observe(element);
    return () => observer.disconnect();
  }, [visible]);

  useEffect(() => {
    if (!visible || !ready || drawn) return;
    let alive = true;
    void thumb(page).then((bitmap) => {
      if (!bitmap) return;
      const element = canvas.current;
      if (!alive || !element) { bitmap.close?.(); return; }
      element.width = bitmap.width;
      element.height = bitmap.height;
      element.getContext("2d")?.drawImage(bitmap, 0, 0);
      bitmap.close?.();
      setDrawn(true);
    });
    return () => { alive = false; };
  }, [visible, ready, drawn, thumb, page]);

  const label = slideLabel(slide);
  return <button ref={button} className={`deck-phone-tile${current ? " current" : ""}${slide.skip ? " skipped" : ""}`}
    aria-current={current || undefined} aria-label={t("mobile.deck.slideN", { n: index + 1 })} onClick={onPick}>
    <canvas ref={canvas} className="deck-phone-thumb" hidden={!drawn} aria-hidden="true" />
    <span className="deck-phone-tile-n">{index + 1}</span>
    {label && <span className="deck-phone-tile-label">{label}</span>}
    {slide.skip && <span className="deck-phone-tile-skip">{t("mobile.deck.skipped")}</span>}
  </button>;
}

/** The slides, in order: a strip under the stage on a phone held upright, a
 * column beside it on an iPad or a phone turned (CSS decides). */
export function DeckPhoneRail({ deck, index, ready, thumb, onPick }: {
  deck: Deck;
  index: number;
  ready: boolean;
  thumb: (page: number) => Promise<ImageBitmap | null>;
  onPick: (index: number) => void;
}) {
  const t = useT();
  const current = useRef<HTMLDivElement>(null);
  // The current tile stays in view as the slide changes.
  useEffect(() => { current.current?.scrollIntoView?.({ block: "nearest", inline: "nearest" }); }, [index]);
  return <nav className="deck-phone-rail" aria-label={t("mobile.deck.rail")}>
    {deck.slides.map((slide, i) => <div key={slide.id} ref={i === index ? current : undefined} className="deck-phone-tile-box">
      <Tile slide={slide} index={i} current={i === index} ready={ready} thumb={thumb} onPick={() => onPick(i)} />
    </div>)}
  </nav>;
}
