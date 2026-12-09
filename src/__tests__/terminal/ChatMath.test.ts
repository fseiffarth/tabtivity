/**
 * Math in the agent Chat: an answer's `$…$`, `$$…$$` (one line or several),
 * `\(…\)` and `\[…\]` reach the chat as `md-math` placeholders through
 * `answerHtml`'s allowlist, with the display flag kept, and the real KaTeX
 * pass (`renderMathIn`) draws them. Code keeps its backslashes as written.
 */
import { describe, expect, it } from "vitest";
import { answerHtml, dollarMath, promptHtml } from "../../../mobile-web/src/terminal/answerMarkdown";
import { linkPathsInHtml } from "../../lib/terminal/pathCandidates";
import { renderMarkdown } from "../../lib/viewers/markdown";
import { renderMathIn } from "../../lib/viewers/mathRender";

function dom(html: string): HTMLElement {
  const host = document.createElement("div");
  host.innerHTML = html;
  return host;
}

function formulas(html: string): { tex: string; display: boolean }[] {
  return Array.from(dom(html).querySelectorAll<HTMLElement>("span.md-math"))
    .map((span) => ({ tex: span.textContent ?? "", display: span.dataset.display === "true" }));
}

describe("agent Chat math", () => {
  it("keeps inline and displayed dollar math, the display flag included", () => {
    expect(formulas(answerHtml("each $x_0$ gives $$\\sum_{x_0} |K_{x_0}|$$ pairs"))).toEqual([
      { tex: "x_0", display: false },
      { tex: "\\sum_{x_0} |K_{x_0}|", display: true },
    ]);
  });

  it("reads a $$ block over several lines as one displayed formula", () => {
    const text = ["Formally:", "", "$$", "\\sum_{x_0} a", "\\;=\\; \\sum_C |C|", "$$", "", "Done."].join("\n");
    expect(formulas(answerHtml(text))).toEqual([{ tex: "\\sum_{x_0} a\n\\;=\\; \\sum_C |C|", display: true }]);
    expect(renderMarkdown("$$ a\nb $$")).toContain('<span class="md-math" data-display="true">a\nb</span>');
  });

  it("leaves an unclosed $$ as text", () => {
    expect(formulas(answerHtml("$$\n\\sum_x"))).toEqual([]);
  });

  it("reads LaTeX's own delimiters as math, but not inside code", () => {
    expect(dollarMath("a \\( x + 1 \\) and \\[y\\]")).toBe("a $x + 1$ and $$y$$");
    expect(dollarMath(["\\[", "\\int f", "\\]"].join("\n"))).toBe(["$$", "\\int f", "$$"].join("\n"));
    expect(dollarMath("run `\\(x\\)` here")).toBe("run `\\(x\\)` here");
    expect(dollarMath(["```", "\\[x\\]", "```"].join("\n"))).toBe(["```", "\\[x\\]", "```"].join("\n"));
    expect(formulas(answerHtml(["\\[", "\\int f", "\\]"].join("\n")))).toEqual([{ tex: "\\int f", display: true }]);
    expect(formulas(promptHtml("why does \\(a=b\\) hold"))).toEqual([{ tex: "a=b", display: false }]);
  });

  it("drops a display flag on anything but a formula", () => {
    const html = answerHtml("plain");
    expect(html).not.toContain("data-display");
  });

  it("links no path inside a formula", () => {
    const html = linkPathsInHtml(answerHtml("see $a/b.tex$"), new Map([["a/b.tex", {}]]));
    expect(dom(html).querySelector("a.file-link")).toBeNull();
  });

  it("draws the formulas with KaTeX, once", () => {
    const host = dom(answerHtml("each $x_0$ and $$\\sum_C |C|$$"));
    renderMathIn(host);
    expect(host.querySelectorAll(".katex")).toHaveLength(2);
    expect(host.querySelectorAll(".katex-display")).toHaveLength(1);
    const drawn = host.innerHTML;
    renderMathIn(host);
    expect(host.innerHTML).toBe(drawn);
  });
});
