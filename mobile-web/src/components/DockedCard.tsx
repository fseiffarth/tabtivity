import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

/**
 * A card drawn where it stands, or in `dock` while there is one, without being
 * mounted again: its React place never changes, only the element holding it
 * moves. So what the reader typed into it survives a turn of the phone.
 * Both wrappers are `display:contents`, so the card lays out as if unwrapped.
 */
export function DockedCard({ enabled, dock, children }: {
  /** Off (Classic): the card alone, no wrappers. Fixed for a screen's life. */
  enabled: boolean;
  dock: HTMLElement | null;
  children: ReactNode;
}) {
  const [holder] = useState(() => {
    const element = document.createElement("div");
    element.style.display = "contents";
    return element;
  });
  const home = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const target = dock ?? home.current;
    target?.appendChild(holder);
  }, [enabled, dock, holder]);
  useLayoutEffect(() => () => holder.remove(), [holder]);
  if (!enabled) return <>{children}</>;
  return <>
    <div ref={home} style={{ display: "contents" }} />
    {createPortal(children, holder)}
  </>;
}
