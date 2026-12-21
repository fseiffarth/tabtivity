/**
 * The presenter's Focus box: the slide outside it is blurred and dimmed a
 * little, the box stays clear with rounded corners.
 *
 * One layer the size of the slide as it is shown (`slide`, host px, the zoom
 * already applied), clipped to it so no blur spills onto the letterbox. Inside,
 * a full-strength blur with the box (grown by the feather band) cut out, a
 * half-strength blur on that band, so the blur fades in instead of starting at
 * a hard edge, and on top a veil drawn as the box's static shadow. One element
 * per strength, not panes, so the blur has no seams. Shared by the speaker's
 * `PresentationOverlay` and the projector's `AudienceInk`, so both screens show
 * the same.
 *
 * Only mounted while a Focus box is set: on WebKitGTK's software path a
 * backdrop filter re-blurs on every repaint beneath it (`themes.css`), which
 * the app's chrome avoids for good; a talk pays it only while the speaker
 * asks for it.
 */

import type { CSSProperties } from "react";
import type { InkBox } from "../../../lib/viewers/deck/present";
import { type Rect, focusLook, inflateRect, roundedRectPath } from "../../../lib/viewers/deck/ink";

function blurStyle(px: number, clip: string): CSSProperties {
  const filter = `blur(${px.toFixed(1)}px)`;
  const clipPath = `path(evenodd, "${clip}")`;
  return { backdropFilter: filter, WebkitBackdropFilter: filter, clipPath, WebkitClipPath: clipPath };
}

export function FocusBlur({ slide, box }: { slide: Rect; box: InkBox }) {
  const { hole, radius, blur, feather } = focusLook(slide, box);
  const whole = roundedRectPath({ left: 0, top: 0, width: slide.width, height: slide.height }, 0);
  const band = inflateRect(hole, feather);
  const bandPath = roundedRectPath(band, radius + feather);
  const holePath = roundedRectPath(hole, radius);
  const veil: CSSProperties = {
    left: hole.left,
    top: hole.top,
    width: hole.width,
    height: hole.height,
    borderRadius: radius,
    boxShadow: [
      "0 0 0 1px rgba(255, 255, 255, 0.5)",
      `0 0 ${(feather * 1.6).toFixed(1)}px ${(feather * 0.4).toFixed(1)}px rgba(12, 16, 24, 0.16)`,
      `0 0 0 ${Math.ceil(Math.max(slide.width, slide.height))}px rgba(12, 16, 24, 0.12)`,
    ].join(", "),
  };
  return (
    <div
      className="deck-focus"
      aria-hidden="true"
      style={{ left: slide.left, top: slide.top, width: slide.width, height: slide.height }}
    >
      <div className="deck-focus-blur" style={blurStyle(blur, `${whole}${bandPath}`)} />
      <div className="deck-focus-blur" style={blurStyle(blur * 0.4, `${bandPath}${holePath}`)} />
      <div className="deck-focus-veil" style={veil} />
    </div>
  );
}
