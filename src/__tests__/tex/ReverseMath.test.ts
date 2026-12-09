/** Reverse SyncTeX inside a formula: the clicked PDF glyph → its place in the draft. */
import { describe, it, expect } from "vitest";
import { foldGlyph, glyphsAtPoint, locateSourceGlyph, sourceTokens } from "../../lib/viewers/tex/reverseMath";
import { locateSourceSpot } from "../../lib/viewers/tex/reverseWord";

/** A document compiled with pdfLaTeX; line 1 is `\documentclass`. */
const SOURCE = String.raw`\documentclass{article}
\usepackage{amsmath,amssymb}
\begin{document}
Some prose with inline math $f(x) = \sum_{i=1}^{n} a_i x^i$ and
more $\alpha \leq \beta$ text here.
\begin{equation}
  E = mc^2 + \frac{a+b}{c-d}
  \int_0^\infty e^{-x^2}\,dx
\end{equation}
Now an align:
\begin{align}
  f(x) &= x^2 + 2x + 1 \\
       &= (x+1)^2 \\
  g(y) &= \sqrt{y} + \frac{1}{y}
\end{align}
and a display
\[
  \mathbf{A} x = \lambda x,
  \quad
  \|x\| = 1
\]
End of text.
\end{document}`;

/** That document's page as pdf.js reads it (`pageTextItemBoxesUnturned`):
 * `[str, x, y, w, h]` in big points. Computer Modern's extension font has no
 * Unicode names, so `∑` and `∫` come back as `P` and `Z`. */
const ITEMS = (
  [
    ["Some prose with inline math", 148.7, 126.8, 125.2, 10], [" ", 273.9, 126.8, 3.3, 10], ["f", 277.2, 126.8, 4.9, 10],
    [" ", 282.1, 126.8, 1.1, 10], ["(", 283.2, 126.8, 3.9, 10], ["x", 287, 126.8, 5.7, 10], [") =", 292.7, 126.8, 14.4, 10],
    [" ", 307.1, 126.8, 2.8, 10], ["P", 309.9, 119.3, 10.5, 10], ["n", 320.4, 124.2, 4.9, 7], ["i", 320.4, 132.2, 2.8, 7],
    ["=1", 323.2, 132.2, 10.1, 7], [" ", 333.3, 132.2, 2.2, 7], ["a", 335.5, 126.8, 5.3, 10], ["i", 340.7, 130.7, 2.8, 7],
    ["x", 344, 126.8, 5.7, 10], ["i", 349.7, 125.6, 2.8, 7], [" ", 352.6, 125.6, 3.8, 7], ["and more", 356.4, 126.8, 41, 10],
    [" ", 397.4, 126.8, 3.3, 10], ["α", 400.7, 126.8, 6.4, 10], [" ", 407.1, 126.8, 2.8, 10], ["≤", 409.9, 126.8, 7.7, 10],
    [" ", 417.6, 126.8, 2.8, 10], ["β", 420.4, 126.8, 5.6, 10], [" ", 426, 126.8, 3.8, 10], ["text here.", 429.9, 126.8, 41.8, 10],
    ["E", 241.1, 154.8, 7.4, 10], [" ", 248.4, 154.8, 3.3, 10], ["=", 251.8, 154.8, 7.7, 10], [" ", 259.5, 154.8, 2.8, 10],
    ["mc", 262.3, 154.8, 13.1, 10], ["2", 275.4, 153.1, 4, 7], [" ", 279.3, 153.1, 2.7, 7], ["+", 282, 154.8, 7.7, 10],
    [" ", 289.8, 154.8, 3.4, 10], ["a", 293.2, 148.1, 5.3, 10], [" ", 298.5, 148.1, 2.2, 10], ["+", 300.7, 148.1, 7.7, 10],
    [" ", 308.4, 148.1, 2.2, 10], ["b", 310.6, 148.1, 4.3, 10], ["c", 293.2, 161.7, 4.3, 10], [" ", 297.5, 161.7, 2.2, 10],
    ["−", 299.8, 161.7, 7.7, 10], [" ", 307.5, 161.7, 2.2, 10], ["d", 309.7, 161.7, 5.2, 10], ["Z", 317.8, 141.3, 5.5, 10],
    [" ", 323.3, 141.3, 4.4, 10], ["∞", 327.7, 146.1, 7.9, 7], ["0", 323.3, 166.3, 4, 7], ["e", 337.8, 154.8, 4.6, 10],
    ["−", 342.5, 153.1, 6.2, 7], ["x", 348.7, 153.1, 4.5, 7], ["2", 353.2, 151.7, 3.4, 5], ["dx", 359.3, 154.8, 10.9, 10],
    [" ", 370.2, 154.8, 94.6, 10], ["(1)", 464.7, 154.8, 12.7, 10], ["Now an align:", 133.8, 181.8, 60.3, 10],
    ["f", 264.2, 203.7, 4.9, 10], [" ", 269.1, 203.7, 1.1, 10], ["(", 270.2, 203.7, 3.9, 10], ["x", 274, 203.7, 5.7, 10],
    [") =", 279.7, 203.7, 14.4, 10], [" ", 294.1, 203.7, 2.8, 10], ["x", 296.9, 203.7, 5.7, 10], ["2", 302.6, 202, 4, 7],
    [" ", 306.5, 202, 2.7, 7], ["+ 2", 309.3, 203.7, 14.9, 10], ["x", 324.2, 203.7, 5.7, 10], [" ", 329.9, 203.7, 2.2, 10],
    ["+ 1", 332.1, 203.7, 15, 10], [" ", 347.1, 203.7, 117.7, 10], ["(2)", 464.8, 203.7, 12.7, 10], ["= (", 286.4, 219.9, 14.4, 10],
    ["x", 300.8, 219.9, 5.7, 10], [" ", 306.4, 219.9, 2.2, 10], ["+ 1)", 308.7, 219.9, 18.8, 10], ["2", 327.5, 218.2, 4, 7],
    [" ", 331.4, 218.2, 133.3, 7], ["(3)", 464.7, 219.9, 12.7, 10], ["g", 265.5, 240.6, 4.8, 10], ["(", 270.6, 240.6, 3.9, 10],
    ["y", 274.5, 240.6, 4.9, 10], [") =", 279.7, 240.6, 14.4, 10], [" ", 294.1, 240.6, 2.8, 10], ["√", 296.9, 233.9, 8.3, 10],
    ["y", 305.2, 240.6, 4.9, 10], [" ", 310.1, 240.6, 2.6, 10], ["+ ", 312.6, 240.6, 11.3, 10], ["1", 323.9, 233.9, 5, 10],
    ["y", 323.8, 247.5, 4.9, 10], [" ", 328.7, 247.5, 136.1, 10], ["(4)", 464.7, 240.6, 12.7, 10],
    ["and a display", 133.8, 267.3, 58.2, 10], ["A", 261.9, 279.2, 8.7, 10], ["x", 270.6, 279.2, 5.7, 10], [" ", 276.3, 279.2, 2.8, 10],
    ["=", 279, 279.2, 7.7, 10], [" ", 286.8, 279.2, 2.8, 10], ["λx,", 289.5, 279.2, 14.3, 10], [" ", 303.8, 279.2, 11.6, 10],
    ["∥", 315.4, 279.2, 5, 10], ["x", 320.4, 279.2, 5.7, 10], ["∥", 326.1, 279.2, 5, 10], [" ", 331.1, 279.2, 2.8, 10],
    ["= 1", 333.9, 279.2, 15.5, 10], ["End of text.", 133.8, 297.2, 52.7, 10],
  ] as [string, number, number, number, number][]
).map(([str, x, y, w, h]) => ({ str, x, y, w, h }));

/** A click at (`x`, `y`) on the page, resolved against `line`, the line the
 * backend names there; the answer as `line: «text»` read back from the source. */
function click(x: number, y: number, line: number) {
  const glyphs = glyphsAtPoint(ITEMS, x, y);
  const hit = glyphs && locateSourceGlyph(SOURCE, line, glyphs);
  if (!hit) return undefined;
  const row = SOURCE.split("\n")[hit.line - 1];
  return `${hit.line}: ${row.slice(0, hit.column - 1)}«${row.slice(hit.column - 1, hit.column - 1 + hit.length)}»`;
}

describe("foldGlyph", () => {
  it("gives a math font's glyph the spelling the source types", () => {
    expect(foldGlyph("−")).toEqual(["-"]);
    expect(foldGlyph("′")).toEqual(["'"]);
    expect(foldGlyph("𝑥")).toEqual(["x"]);
    expect(foldGlyph("ϵ")).toEqual(foldGlyph("ε"));
    expect(foldGlyph("ﬁ")).toEqual(["f", "i"]);
    expect(foldGlyph("é")).toEqual(["e"]);
    // pdfTeX prints `\neq` as a slash glyph over `=`.
    expect(foldGlyph("≠")).toEqual(["="]);
    expect(foldGlyph(" ̸")).toEqual([]);
  });
});

describe("sourceTokens", () => {
  const read = (text: string) => sourceTokens(text).map((t) => (t.wild ? "?" : t.text) + (t.math ? "" : "·"));

  it("reads a formula as the glyphs it prints", () => {
    expect(read(String.raw`$\alpha_i \leq \frac{a-1}{\sqrt[3]{x}}$`)).toEqual(["α", "i", "≤", "a", "-", "1", "√", "3", "x"]);
    expect(read(String.raw`\[ \sin x \neq \|y\| \]`)).toEqual(["s", "i", "n", "x", "=", "∥", "y", "∥"]);
  });

  it("tells prose from formula and lowercases only the prose", () => {
    expect(read("Let $X$ be.")).toEqual(["l·", "e·", "t·", "X", "b·", "e·", ".·"]);
  });

  it("leaves out what the page never shows", () => {
    const text = String.raw`\begin{equation}\label{eq:one} % a = b
  x \\[2pt] \nonumber y \tag{2}
\end{equation}`;
    expect(read(text)).toEqual(["x", "y", "2"]);
    expect(read(String.raw`As in~\cite[p.~3]{knuth84} and \ref{sec:a}`)).toEqual(["a·", "s·", "i·", "n·", "a·", "n·", "d·"]);
    expect(read(String.raw`$\begin{array}{cc} a & b \end{array}$`)).toEqual(["a", "b"]);
  });

  it("takes an unknown command in a formula for a macro that may print", () => {
    expect(read(String.raw`$\R^d$ and \emph{so}`)).toEqual(["?", "d", "a·", "n·", "d·", "s·", "o·"]);
  });

  it("gives each glyph the span that spells it", () => {
    const [x, leq] = sourceTokens("a\n  $x \\leq 1$", 7).filter((t) => t.math);
    expect(x).toMatchObject({ line: 8, column: 4, length: 1 });
    expect(leq).toMatchObject({ text: "≤", line: 8, column: 6, length: 4 });
  });
});

describe("a click in a formula", () => {
  it("lands on the glyph in an inline formula", () => {
    expect(click(290, 132, 4)).toBe("4: Some prose with inline math $f(«x»");
    expect(click(338, 132, 4)).toBe(String.raw`4: Some prose with inline math $f(x) = \sum_{i=1}^{n} «a»`);
    expect(click(351, 129, 4)).toBe(String.raw`4: Some prose with inline math $f(x) = \sum_{i=1}^{n} a_i x^«i»`);
  });

  it("finds a symbol by the command that prints it", () => {
    // The line SyncTeX names is the row's first; the formula is on the next.
    expect(click(404, 132, 4)).toBe(String.raw`5: more $«\alpha»`);
    expect(click(414, 132, 5)).toBe(String.raw`5: more $\alpha «\leq»`);
    expect(click(301, 239, 15)).toBe(String.raw`14:   g(y) &= «\sqrt»`);
    expect(click(318, 284, 19)).toBe(String.raw`20:   «\|»`);
  });

  it("finds a big operator pdf.js reads back as a letter", () => {
    expect(click(315, 124, 4)).toBe(String.raw`4: Some prose with inline math $f(x) = «\sum»`);
    expect(click(321, 146, 9)).toBe(String.raw`8:   «\int»`);
  });

  it("finds limits TeX prints before the operator's subscript", () => {
    expect(click(323, 128, 4)).toBe(String.raw`4: Some prose with inline math $f(x) = \sum_{i=1}^{«n»`);
    expect(click(322, 136, 4)).toBe(String.raw`4: Some prose with inline math $f(x) = \sum_{«i»`);
    expect(click(332, 150, 9)).toBe(String.raw`8:   \int_0^«\infty»`);
  });

  it("names the line of a display formula, not the environment's last", () => {
    // SyncTeX answers `\end{equation}` (9) for every glyph of the equation.
    expect(click(245, 160, 9)).toBe("7:   «E»");
    expect(click(296, 153, 9)).toBe(String.raw`7:   E = mc^2 + \frac{«a»`);
    expect(click(304, 167, 9)).toBe(String.raw`7:   E = mc^2 + \frac{a+b}{c«-»`);
    expect(click(351, 157, 9)).toBe(String.raw`8:   \int_0^\infty e^{-«x»`);
  });

  it("tells the rows of an align apart", () => {
    // SyncTeX answers `\end{align}` (15) for all three.
    expect(click(277, 209, 15)).toBe("12:   f(«x»");
    expect(click(327, 209, 15)).toBe("12:   f(x) &= x^2 + 2«x»");
    expect(click(304, 225, 15)).toBe("13:        &= («x»");
    expect(click(326, 252, 15)).toBe(String.raw`14:   g(y) &= \sqrt{y} + \frac{1}{«y»`);
  });

  it("takes the nearest glyph for a click beside one", () => {
    // Between the numerator and the denominator, nearer the `c`.
    expect(click(295, 160.5, 9)).toBe(String.raw`7:   E = mc^2 + \frac{a+b}{«c»`);
    expect(glyphsAtPoint(ITEMS, 300, 500)).toBeUndefined();
  });

  it("sends an equation number to the end of its row", () => {
    expect(click(471, 160, 9)).toBe(String.raw`8:   \int_0^\infty e^{-x^2}\,d«x»`);
    expect(click(471, 225, 15)).toBe("13:        &= (x+1)^«2»");
  });

  it("leaves the prose to the word matcher", () => {
    expect(click(211, 132, 4)).toBeUndefined();
    expect(click(451, 132, 5)).toBeUndefined();
    expect(click(160, 187, 10)).toBeUndefined();
    // And a paragraph with no formula is not read at all.
    expect(locateSourceGlyph("Plain words here.", 1, { chars: ["w", "o", "r", "d", "s"], index: 2 })).toBeUndefined();
  });
});

describe("locateSourceGlyph", () => {
  const at = (source: string, hit: { line: number; column: number; length: number } | undefined) =>
    hit && source.split("\n")[hit.line - 1].slice(hit.column - 1, hit.column - 1 + hit.length) + "@" + hit.column;

  it("keeps two like glyphs in their order when one is out of place", () => {
    // `\frac{1}{n}\sum_{i=1}^{n}` prints `1 n n ∑ i = 1`: the first `n` is the
    // denominator, the second the upper limit.
    const source = String.raw`so $\bar{x} = \frac{1}{n} \sum_{i=1}^{n} x_i$ holds`;
    const chars = [..."sox=1nn∑i=1xiholds"];
    expect(at(source, locateSourceGlyph(source, 1, { chars, index: 5 }))).toBe("n@24");
    expect(at(source, locateSourceGlyph(source, 1, { chars, index: 6 }))).toBe("n@39");
  });

  it("lands a macro's glyph on the macro", () => {
    const source = String.raw`Let $x \in \R^d$ be a point.`;
    const chars = [..."Letx∈Rdbeapoint."];
    expect(at(source, locateSourceGlyph(source, 1, { chars, index: 5 }))).toBe(String.raw`\R@12`);
  });

  it("picks the occurrence whose neighbours agree", () => {
    const source = String.raw`First $a + b = c$ and then $a - b = d$ follow.`;
    const second = [..."Firsta+b=candthena-b=dfollow."];
    expect(at(source, locateSourceGlyph(source, 1, { chars: second, index: 19 }))).toBe("b@33");
    expect(at(source, locateSourceGlyph(source, 1, { chars: second, index: 7 }))).toBe("b@12");
  });

  it("keeps the line jump when too little agrees", () => {
    const source = String.raw`Some words and $x^2 + y^2 = z^2$ here.`;
    expect(locateSourceGlyph(source, 1, { chars: [..."qqqxqqq"], index: 3 })).toBeUndefined();
  });
});

describe("locateSourceSpot", () => {
  it("places a formula click by its glyph and a prose click by its word", () => {
    const glyphs = glyphsAtPoint(ITEMS, 327, 209);
    expect(locateSourceSpot(SOURCE, 15, { words: [], index: 0, glyphs })).toEqual({ line: 12, column: 18, length: 1, math: true });
    const prose = glyphsAtPoint(ITEMS, 451, 132);
    expect(locateSourceSpot(SOURCE, 5, { words: ["text", "here"], index: 1, glyphs: prose })).toEqual({
      line: 5,
      column: 31,
      length: 4,
      math: false,
    });
    expect(locateSourceSpot(SOURCE, 5, { words: [], index: 0, glyphs: prose })).toBeUndefined();
  });
});
