/**
 * PDF Present in the browser desktop client, which has one window: the present
 * window's component laid over the app's own page instead (`usePdfPresent`).
 */
import { createPortal } from "react-dom";
import { PdfPresentApp, type PdfPresentAppProps } from "./PdfPresentApp";

export function PdfPresentOverlay({ inline }: { inline: ({ label: string } & NonNullable<PdfPresentAppProps["inline"]>) | null }) {
  if (!inline) return null;
  return createPortal(
    <div className="pdf-present-overlay">
      <PdfPresentApp label={inline.label} inline={inline} />
    </div>,
    document.body,
  );
}
