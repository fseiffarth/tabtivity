import { Fragment } from "react";

/** A path as text that wraps after its separators. Browsers offer no line break
 *  at a `\`, and at a `/` not before a digit, so a long path would otherwise
 *  break in the middle of a name. `<wbr>` adds nothing to the copied text. */
export function BreakablePath({ path }: { path: string }) {
  return (
    <>
      {path.split(/(?<=[\\/])(?![\\/])/).map((part, i) => (
        <Fragment key={i}>
          {i > 0 && <wbr />}
          {part}
        </Fragment>
      ))}
    </>
  );
}
