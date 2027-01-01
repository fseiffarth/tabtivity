import { useSyncExternalStore } from "react";
import { useT } from "../../../src/lib/i18n";
import { isUntested } from "../../../src/lib/untested";
import { readFlag, writeFlag } from "../prefs";

// Files at the whole window of a wide screen (`filesFull` on this device):
// the library and a file opened from a chat stand over the chat instead of in
// the pane beside it, and an open file over its folder. One choice for all
// three, so every surface that would stand beside something asks it here.

const listeners = new Set<() => void>();
/** The choice where storage refused it (a private browser): for this visit. */
let unsaved: boolean | null = null;

const snapshot = () => unsaved ?? readFlag("filesFull");
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

function toggleFilesFull(): void {
  const next = !snapshot();
  writeFlag("filesFull", next);
  unsaved = readFlag("filesFull") === next ? null : next;
  listeners.forEach((listener) => listener());
}

export const useFilesFull = (): boolean => useSyncExternalStore(subscribe, snapshot, () => false);

/** The button in the library's head and a file's: full screen, and back to
 * side by side. Drawn only where there is something to stand beside.
 * `tagged`: the head around it already carries the untested pill. */
export function FilesFullButton({ className, tagged = false }: { className: string; tagged?: boolean }) {
  const t = useT();
  const full = useFilesFull();
  const word = t(full ? "mobile.files.full.off" : "mobile.files.full.on");
  return <>
    <button type="button" className={`${className} files-full`} onClick={toggleFilesFull} aria-label={word} title={word}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d={full ? "M20 4l-6 6M14 5v5h5M4 20l6-6M5 14h5v5" : "M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7"} /></svg>
    </button>
    {!tagged && isUntested("mobile.files.full") && <span className="untested">{t("mobile.outbox.untested")}</span>}
  </>;
}
