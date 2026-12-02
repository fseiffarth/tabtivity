import { Children, isValidElement, type ReactNode } from "react";

/**
 * Notices that come and go while the user works (a save failure, a compile
 * result, a poll's warning) float over the edge of the content from a
 * zero-height anchor, so showing or clearing one never moves the text, list
 * or page under the user's cursor. Put the anchor where the banner used to
 * sit in the flex column: `top` floats the stack down over the content below
 * the anchor, `bottom` floats it up over the content above (above a composer).
 *
 * Each child keeps its own class and tint; the wrapper adds an opaque backing,
 * a border, the corners and the shadow. A child that renders nothing (a
 * banner component returning null) leaves no box behind.
 */
export function FloatingBanners({
  children,
  placement = "top",
  align = "end",
}: {
  children: ReactNode;
  placement?: "top" | "bottom";
  /** `end` hugs the right edge (short notices); `stretch` spans the width (cards with lists). */
  align?: "end" | "stretch";
}) {
  const items = Children.toArray(children);
  return (
    <div className={`float-banners float-banners--${placement} float-banners--${align}`}>
      {items.length > 0 && (
        <div className="float-banners-stack">
          {items.map((child, i) => (
            <div className="float-banners-item" key={isValidElement(child) && child.key != null ? child.key : i}>{child}</div>
          ))}
        </div>
      )}
    </div>
  );
}
