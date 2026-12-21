import { lazy, Suspense, useRef, useState, type ComponentType, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useT } from "../../../src/lib/i18n";
import { BackNest, useBackLayer } from "../backStack";
import type { ScanIncoming, ScanViewProps } from "./ScanView";

/** Stands in for the scanner when its chunk did not arrive (the tunnel
 * dropped, or the desktop updated under an open page and the old chunk is
 * gone): says so and closes, instead of taking the screen down with it. */
function ScanUnavailable({ onClose }: ScanViewProps) {
  const t = useT();
  useBackLayer(onClose);
  return <section className="scan-layer scan-loading" role="dialog" aria-modal="true" aria-label={t("mobile.scan.title")}>
    <p className="sheet-note error" role="alert">{t("mobile.scan.loadFailed")}</p>
    <button type="button" onClick={onClose}>{t("common.close")}</button>
  </section>;
}

/** Stands in while the scanner's chunk is on its way. Back closes it, as it
 * would the scanner: without a layer of its own, Back would step the screen
 * underneath it instead. */
function ScanLoading({ onClose }: { onClose: () => void }) {
  const t = useT();
  useBackLayer(onClose);
  return <div className="scan-layer scan-loading" role="status">{t("mobile.scan.loading")}</div>;
}

let loaded: ComponentType<ScanViewProps> | null = null;
/** The scanner view and pdf-lib: their own chunk, fetched once a photo has
 * arrived, so the phone's entry bundle carries only the inputs below. A scan
 * keeps the view it started with; a chunk that did not arrive is forgotten,
 * so the next scan asks for it again instead of staying unavailable until
 * the app is reloaded. */
function scanView(): ComponentType<ScanViewProps> {
  loaded ??= lazy(() => import("./ScanView").catch(() => {
    loaded = null;
    return { default: ScanUnavailable };
  }));
  return loaded;
}

/**
 * **Scan a document** for whoever offers it (the files library's **Scan
 * here**, the project ＋ sheet, a tab's attach tray): `open` starts the
 * phone's camera — inside the tap, which the camera needs — and the photo it
 * returns opens the scanner on it; Save hands the PDF to `onDone`. A
 * cancelled camera leaves nothing on screen.
 *
 * `view` holds two hidden inputs, drawn eagerly so `open` can click them in
 * the tap: the camera (`capture`) and a photo picker for pages already taken.
 * They hang off `<body>`, not beside the scanner: the open scanner makes
 * what stands beside it `inert` (`useModalFocus`), and its own **Add page**
 * must still be able to click them. The scanner itself is lazy (`ScanView`).
 * `maxBytes` is the route's limit; a larger PDF is refused in the scanner,
 * with the pages kept.
 */
export function useDocumentScanner({ onDone, testId, maxBytes }: {
  onDone: (file: File) => void;
  testId: string;
  maxBytes?: number;
}): { open: () => void; view: ReactNode } {
  const camera = useRef<HTMLInputElement>(null);
  const photos = useRef<HTMLInputElement>(null);
  const seq = useRef(0);
  /** One scan from its first photo to Save or discard; its id remounts the view. */
  const [session, setSession] = useState<{ id: number; View: ComponentType<ScanViewProps> } | null>(null);
  const [incoming, setIncoming] = useState<ScanIncoming | null>(null);
  const done = useRef(onDone);
  done.current = onDone;

  const take = (list: FileList | null) => {
    const files = Array.from(list ?? []);
    if (files.length === 0) return;
    seq.current += 1;
    setIncoming({ seq: seq.current, files });
    const id = seq.current;
    setSession((current) => current ?? { id, View: scanView() });
  };
  const close = () => {
    setSession(null);
    setIncoming(null);
  };

  const inputs = <>
    <input ref={camera} type="file" accept="image/*" capture="environment" hidden aria-hidden="true" tabIndex={-1} data-testid={`${testId}-camera`}
      onChange={(event) => { take(event.target.files); event.target.value = ""; }} />
    <input ref={photos} type="file" accept="image/*" multiple hidden aria-hidden="true" tabIndex={-1} data-testid={`${testId}-photos`}
      onChange={(event) => { take(event.target.files); event.target.value = ""; }} />
  </>;
  const view = <>
    {createPortal(inputs, document.body)}
    {/* Nested: Back steps the scanner before the screen that opened it. */}
    {session !== null && <BackNest><Suspense fallback={<ScanLoading onClose={close} />}>
      <session.View key={session.id} incoming={incoming} maxBytes={maxBytes}
        onCamera={() => camera.current?.click()} onPhotos={() => photos.current?.click()}
        onDone={(file) => done.current(file)} onClose={close} />
    </Suspense></BackNest>}
  </>;

  return { open: () => camera.current?.click(), view };
}
