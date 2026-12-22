/**
 * Beamer `\note{…}` import (`lib/viewers/deck/beamerNotes`): notes are read
 * from the source, matched to pages through SyncTeX lines (never by counting
 * frames), filtered by overlay spec, and copied onto slides.
 */

import { describe, it, expect } from "vitest";
import {
  applyNotes,
  latexToPlain,
  notesForPages,
  parseBeamerNotes,
  parseOverlaySpec,
} from "../../lib/viewers/deck/beamerNotes";
import { blankSlide, emptyDeck } from "../../lib/viewers/deck/model";

const TEX = [
  "\\documentclass{beamer}", // 1
  "\\title{Talk}", // 2
  "\\begin{document}", // 3
  "\\begin{frame}{Intro}", // 4
  "  Hello", // 5
  "  \\note{Say \\emph{hi}. % not this", // 6
  "  and smile}", // 7
  "\\end{frame}", // 8
  "\\begin{frame}{Steps}", // 9
  "  A \\pause B \\pause C", // 10
  "  \\note<2>{Only on B}", // 11
  "  \\note[item]{First point}", // 12
  "  \\note[item]<3->{From C on}", // 13
  "\\end{frame}", // 14
  "\\note{After steps}", // 15
  "\\begin{frame}{Bare}", // 16
  "  No notes here", // 17
  "\\end{frame}", // 18
  "\\end{document}", // 19
].join("\n");

describe("parseBeamerNotes", () => {
  it("finds frames with their lines and notes, comments dropped", () => {
    const frames = parseBeamerNotes(TEX);
    expect(frames.map((f) => [f.start, f.end])).toEqual([
      [4, 8],
      [9, 14],
      [16, 18],
    ]);
    expect(frames[0].notes).toEqual([{ on: null, text: "Say hi.\nand smile" }]);
    expect(frames[1].notes.map((n) => n.text)).toEqual([
      "Only on B",
      "• First point",
      "• From C on",
      "After steps",
    ]);
    expect(frames[1].notes[3].on).toBe("last");
    expect(frames[2].notes).toEqual([]);
  });

  it("ignores a commented-out note and an escaped percent stays", () => {
    const frames = parseBeamerNotes("\\begin{frame}\n% \\note{gone}\n\\note{50\\% done}\n\\end{frame}");
    expect(frames[0].notes.map((n) => n.text)).toEqual(["50% done"]);
  });
});

describe("parseOverlaySpec", () => {
  it("reads numbers, ranges and open ranges", () => {
    expect(parseOverlaySpec("2")).toEqual({ slides: [2], from: null });
    expect(parseOverlaySpec("1,3-4")).toEqual({ slides: [1, 3, 4], from: null });
    expect(parseOverlaySpec("-2")).toEqual({ slides: [1, 2], from: null });
    expect(parseOverlaySpec("1,3-")).toEqual({ slides: [1], from: 3 });
  });
  it("gives up (show everywhere) on specs it does not understand", () => {
    expect(parseOverlaySpec("+-")).toBeNull();
    expect(parseOverlaySpec("beamer|2")).toBeNull();
  });
});

describe("latexToPlain", () => {
  it("turns lists, breaks and formatting into plain lines", () => {
    expect(
      latexToPlain("\\begin{itemize}\\item \\textbf{One}\\item Two\\end{itemize}Then\\\\ next \\ldots"),
    ).toBe("• One\n• Two\nThen\nnext …");
    expect(latexToPlain("\\begin{enumerate}\\item a \\item b\\end{enumerate}")).toBe("1. a\n2. b");
    expect(latexToPlain("See \\href{https://x.org}{the site}~--- \\alert<2>{now}")).toBe("See the site — now");
  });
});

describe("notesForPages", () => {
  // Page 1 is the title-less intro frame, pages 2-4 the three overlays of
  // "Steps" (one also touching the preamble line 2, as a footline would),
  // page 5 the bare frame, page 6 a page with no SyncTeX lines.
  const pages = [
    { page: 1, lines: [5, 6] },
    { page: 2, lines: [2, 10] },
    { page: 3, lines: [10, 11] },
    { page: 4, lines: [10, 12, 13] },
    { page: 5, lines: [17] },
    { page: 6 },
  ];

  it("matches pages to frames by lines and honours overlay specs", () => {
    const out = notesForPages(parseBeamerNotes(TEX), pages);
    expect(out.get(1)).toBe("Say hi.\nand smile");
    expect(out.get(2)).toBe("• First point");
    expect(out.get(3)).toBe("Only on B\n• First point");
    expect(out.get(4)).toBe("• First point\n• From C on\nAfter steps");
    expect(out.has(5)).toBe(false);
    expect(out.has(6)).toBe(false);
  });

  it("assigns nothing without SyncTeX lines", () => {
    expect(notesForPages(parseBeamerNotes(TEX), [{ page: 1 }, { page: 2 }]).size).toBe(0);
  });
});

describe("applyNotes", () => {
  it("fills empty notes, counts replacements, keeps slides the source has no note for", () => {
    const deck = emptyDeck("talk.pdf", "talk.tex");
    deck.slides = [1, 2, 3].map((p) => blankSlide(p));
    deck.slides[1] = { ...deck.slides[1], notes: "typed by hand" };
    deck.slides[2] = { ...deck.slides[2], notes: "kept" };
    const r = applyNotes(deck, new Map([
      [1, "from tex"],
      [2, "also tex"],
    ]));
    expect(r.filled).toBe(1);
    expect(r.replaced).toBe(1);
    expect(r.deck.slides.map((s) => s.notes)).toEqual(["from tex", "also tex", "kept"]);
  });

  it("returns the same deck when nothing changes", () => {
    const deck = emptyDeck("talk.pdf");
    deck.slides = [{ ...blankSlide(1), notes: "same" }];
    const r = applyNotes(deck, new Map([[1, "same"]]));
    expect(r.deck).toBe(deck);
    expect(r.filled + r.replaced).toBe(0);
  });
});
