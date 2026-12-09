/**
 * KaTeX over the `md-math` placeholders `renderMarkdown` emits
 * (`<span class="md-math" data-display="true|false">ESCAPED_TEX</span>`): the
 * markdown preview (`markdownEnrich`) and the agent Chat view both run it on
 * their committed DOM. Loaded lazily by both, so KaTeX and its fonts stay out
 * of the first chunk.
 *
 * SECURITY: KaTeX reads each span's textContent (never HTML) with
 * `trust: false` — no `\href`, `\url`, `\includegraphics` or `\htmlClass` —
 * and `throwOnError: false`, so one bad formula shows as red source instead
 * of breaking the rest. Each span is flagged once handled (`data-math-done`):
 * a re-run skips it.
 */

import katex from "katex";
import "katex/dist/katex.min.css";

export function renderMathIn(container: ParentNode): void {
  const spans = container.querySelectorAll<HTMLElement>("span.md-math:not([data-math-done])");
  for (const span of Array.from(spans)) {
    span.setAttribute("data-math-done", "");
    const tex = span.textContent ?? "";
    const displayMode = span.dataset.display === "true";
    katex.render(tex, span, { displayMode, throwOnError: false, trust: false });
  }
}
