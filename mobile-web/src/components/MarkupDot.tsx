import { useT } from "../../../src/lib/i18n";

/**
 * The ✎ on a file row or tile that has an open markup (the listing row's
 * `markup` field, `docs/markup_objects_plan.md` §6.2 door 6): "open", or
 * "needs" — a question or ticked marks wait on the reader, which adds a "!"
 * and the accent (never the colour alone). Desktop's file markers say the
 * same (`markupObjects.marker*`).
 */
export function MarkupDot({ markup }: { markup?: "open" | "needs" }) {
  const t = useT();
  if (markup !== "open" && markup !== "needs") return null;
  const label = t(markup === "needs" ? "markupObjects.markerNeeds" : "markupObjects.marker");
  return <span className={`markup-dot${markup === "needs" ? " needs" : ""}`} role="img" aria-label={label} title={label}>
    {markup === "needs" ? "✎!" : "✎"}
  </span>;
}
