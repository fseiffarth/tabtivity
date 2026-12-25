import { useLayoutEffect, useRef } from "react";
import type { Crumb } from "./FilesLibrary";

/** The folders from the project root down to the one shown, as a row under
 * the head that scrolls sideways and stands at its end: a tap on one goes
 * there; the last is where the library stands. The path menu (the title)
 * offers the same. */
export function PathBar({ trail, label, onPick }: { trail: Crumb[]; label: string; onPick: (index: number) => void }) {
  const bar = useRef<HTMLOListElement>(null);
  useLayoutEffect(() => {
    const node = bar.current;
    if (node) node.scrollLeft = node.scrollWidth;
  }, [trail]);
  return <nav className="files-path" aria-label={label}>
    <ol ref={bar}>
      {trail.map((crumb, index) => {
        const last = index === trail.length - 1;
        return <li key={`${index}/${crumb.name}`}>
          {last
            ? <span aria-current="location">{crumb.name}</span>
            : <button onClick={() => onPick(index)}>{crumb.name}</button>}
        </li>;
      })}
    </ol>
  </nav>;
}
