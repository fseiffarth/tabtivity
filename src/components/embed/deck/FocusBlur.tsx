/**
 * The presenter's Focus box: the slide outside it is blurred.
 *
 * Four panes around the box, each blurring what is painted beneath it
 * (`backdrop-filter`), over the slide as it is shown (`slide`, host px, the
 * zoom already applied). Shared by the speaker's `PresentationOverlay` and the
 * projector's `AudienceInk`, so both screens blur the same part of the slide.
 *
 * Only mounted while a Focus box is set: on WebKitGTK's software path a
 * backdrop filter re-blurs on every repaint beneath it (`themes.css`), which
 * the app's chrome avoids for good; a talk pays it only while the speaker
 * asks for it.
 */

import type { CSSProperties } from "react";
import type { InkBox } from "../../../lib/viewers/deck/present";
import { type Rect, focusBlurPx, focusPanes } from "../../../lib/viewers/deck/ink";

export function FocusBlur({ slide, box }: { slide: Rect; box: InkBox }) {
  const filter = `blur(${focusBlurPx(slide.height).toFixed(1)}px)`;
  return (
    <div className="deck-focus" aria-hidden="true">
      {focusPanes(slide, box).map((p, i) => {
        const style: CSSProperties = {
          left: p.left,
          top: p.top,
          width: p.width,
          height: p.height,
          backdropFilter: filter,
          WebkitBackdropFilter: filter,
        };
        return <div key={i} className="deck-focus-pane" style={style} />;
      })}
    </div>
  );
}
