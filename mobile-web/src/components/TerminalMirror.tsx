import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useT } from "../../../src/lib/i18n";
import { isUntested } from "../../../src/lib/untested";
import { selectionReaches } from "../textSelection";
import type { ReadableSpan } from "../terminal/readableScreen";
import type { MirrorLine, MirrorView } from "../terminal/terminalMirror";

/** How far from its bottom the mirror still counts as showing the newest
 * output: a fraction of a row, since it never re-wraps under the reader. */
const NEAR_BOTTOM = 24;

/** Frozen chunks (×400 lines) each "Show earlier output" tap adds. */
const REVEAL_CHUNKS = 1;

/** Puts the box on its newest line — unless the reader holds words selected
 * in it, which stay under the phone's handles. */
function stickToBottom(element: HTMLElement | null) {
  if (!element || selectionReaches(element)) return;
  element.scrollTop = element.scrollHeight;
}

interface DrawnSpan extends ReadableSpan {
  cursor?: boolean;
}

/** The line's spans with the cursor's character split out into its own span. */
function withCursor(spans: readonly ReadableSpan[], at: number): DrawnSpan[] {
  const out: DrawnSpan[] = [];
  let offset = 0;
  let placed = false;
  for (const span of spans) {
    const end = offset + span.text.length;
    if (!placed && at >= offset && at < end) {
      const index = at - offset;
      if (index > 0) out.push({ ...span, text: span.text.slice(0, index) });
      out.push({ ...span, text: span.text.slice(index, index + 1), cursor: true });
      if (index + 1 < span.text.length) out.push({ ...span, text: span.text.slice(index + 1) });
      placed = true;
    } else out.push(span);
    offset = end;
  }
  if (!placed) out.push({ text: " ", cursor: true });
  return out;
}

const MirrorRow = memo(function MirrorRow({ line }: { line: MirrorLine }) {
  if (line.text === "" && line.cursor === undefined) return <div className="mirror-line mirror-blank" />;
  const spans: DrawnSpan[] = line.cursor === undefined ? line.spans : withCursor(line.spans, line.cursor);
  return <div className={line.rule ? "mirror-line rule" : "mirror-line"}>{spans.map((span, index) => {
    const className = [span.className, span.cursor ? "mirror-cursor" : ""].filter(Boolean).join(" ") || undefined;
    return className || span.color || span.background
      ? <span key={index} className={className} style={{ color: span.color, background: span.background }}>{span.text}</span>
      : <span key={index}>{span.text}</span>;
  })}</div>;
});

/** A block of mirror lines, memoized on the array: a frozen chunk and the open
 * chunk keep their reference, so a frame that only redraws the live tail
 * renders nothing above it. */
const MirrorBlock = memo(function MirrorBlock({ lines }: { lines: readonly MirrorLine[] }) {
  return <>{lines.map((line) => <MirrorRow key={line.key} line={line} />)}</>;
});

/**
 * Terminal view's session, re-wrapped to the phone's width
 * (`terminal/terminalMirror.ts`): scrolled natively, following the newest
 * output while the reader is at the bottom — not while they are scrolled up or
 * hold a selection in it — and staying there when the box shrinks under the
 * keyboard or a growing composer.
 *
 * The DOM holds the live tail, the open chunk and the newest frozen chunk;
 * "Show earlier output" adds older chunks above without moving the line the
 * reader is on. While the reader is scrolled up, the window's top stays put
 * as new chunks freeze, so nothing slides out from under them; back at the
 * bottom it shrinks again.
 */
export function TerminalMirror({ mirror }: { mirror: MirrorView }) {
  const t = useT();
  const box = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const anchor = useRef<{ height: number; top: number } | undefined>(undefined);
  const [away, setAway] = useState(false);
  /** The oldest chunk drawn, by id; undefined draws the newest one only. */
  const [fromId, setFromId] = useState<number | undefined>(undefined);

  const chunks = mirror.chunks;
  const start = useMemo(() => {
    if (fromId === undefined) return Math.max(0, chunks.length - 1);
    const index = chunks.findIndex((chunk) => chunk.id >= fromId);
    return index < 0 ? chunks.length : index;
  }, [chunks, fromId]);
  const visible = useMemo(() => chunks.slice(start), [chunks, start]);
  const hiddenLines = useMemo(
    () => chunks.slice(0, start).reduce((sum, chunk) => sum + chunk.lines.length, 0),
    [chunks, start],
  );

  // A replay empties the log: a window pinned to its old chunks goes with it.
  useEffect(() => { if (chunks.length === 0) setFromId(undefined); }, [chunks.length]);

  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const held = anchor.current;
    if (held) {
      // Revealing prepends; put the line the reader was on back under them.
      anchor.current = undefined;
      element.scrollTop = held.top + (element.scrollHeight - held.height);
      return;
    }
    if (atBottom.current) stickToBottom(element);
  }, [mirror, start]);

  // The keyboard opening or the composer growing shrinks the box without
  // moving its offset, which slid the newest output under the composer.
  useEffect(() => {
    const element = box.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      if (!atBottom.current) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => stickToBottom(element));
    });
    observer.observe(element);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, []);

  const onScroll = () => {
    const element = box.current;
    if (!element) return;
    const near = element.scrollHeight - element.scrollTop - element.clientHeight <= NEAR_BOTTOM;
    atBottom.current = near;
    setAway(!near);
    if (!near && fromId === undefined && visible.length > 0) setFromId(visible[0].id);
    if (near && fromId !== undefined && anchor.current === undefined) setFromId(undefined);
  };

  const showEarlier = () => {
    const element = box.current;
    if (element) anchor.current = { height: element.scrollHeight, top: element.scrollTop };
    setFromId(chunks[Math.max(0, start - REVEAL_CHUNKS)]?.id);
  };

  const jump = () => {
    atBottom.current = true;
    setAway(false);
    const element = box.current;
    if (element) element.scrollTop = element.scrollHeight;
  };

  return <>
    <div ref={box} className="terminal-mirror" data-steer-scroll aria-label={t("mobile.focus.terminal")} onScroll={onScroll}>
      {isUntested("mobile.terminal.mirror") && <em className="terminal-mirror-untested">{t("mobile.focus.untested")}</em>}
      {hiddenLines > 0 && <button type="button" className="readable-earlier" onClick={showEarlier}>{t("mobile.focus.earlierOutput", { count: hiddenLines.toLocaleString() })}</button>}
      {hiddenLines === 0 && mirror.dropped && <div className="readable-notice">{t("mobile.terminal.mirrorDropped")}</div>}
      <div className="mirror-lines">
        {visible.map((chunk) => <MirrorBlock key={chunk.id} lines={chunk.lines} />)}
        <MirrorBlock lines={mirror.open} />
        <MirrorBlock lines={mirror.tail} />
      </div>
    </div>
    {away && <button type="button" className="readable-jump" onClick={jump}>{t("mobile.focus.jumpLatest")}</button>}
  </>;
}
