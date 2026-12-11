/**
 * Threat model gap 166: the math passes, and the link and image passes beside
 * them, read forward once. A run of openers with no closer (a project's
 * Markdown file, an agent's answer or plan) used to rescan the rest of the
 * run from every opener — 80 KB of `$$` lines held the UI thread 4.5 s, 1 MB
 * about 12 minutes. The scans must still read exactly what the patterns they
 * replaced read, and a formula longer than `MATH_MAX` stays text.
 */
import { describe, expect, it } from "vitest";
import { answerHtml, dollarMath } from "../../../mobile-web/src/terminal/answerMarkdown";
import { renderMarkdown } from "../../lib/viewers/markdown";
import {
  isSpaceAt,
  MATH_MAX,
  replaceDelimited,
  replaceLinks,
  type Delimiters,
} from "../../lib/viewers/forwardScan";

const MB = 1024 * 1024;

function timed(run: () => unknown): number {
  const start = performance.now();
  run();
  return performance.now() - start;
}

/** Deterministic pseudo-random generator, so a failure reproduces. */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state / 0x80000000;
  };
}

describe("the forward scans read what the patterns they replace read", () => {
  const cases: { name: string; pattern: RegExp; delimiters: Delimiters }[] = [
    {
      name: "\\[…\\]",
      pattern: /\\\[(.+?)\\\]/g,
      delimiters: { open: "\\[", close: "\\]", barrier: /[\n\r\u2028\u2029]/g },
    },
    {
      name: "\\(…\\)",
      pattern: /\\\((.+?)\\\)/g,
      delimiters: { open: "\\(", close: "\\)", barrier: /[\n\r\u2028\u2029]/g },
    },
    {
      name: "$$…$$",
      pattern: /\$\$(?!\s)([^\n]+?)(?<!\s)\$\$/g,
      delimiters: {
        open: "$$",
        close: "$$",
        barrier: /\n/g,
        openOk: (text, at) => at < text.length && !isSpaceAt(text, at),
        closeOk: (text, at) => !isSpaceAt(text, at - 1),
      },
    },
    {
      name: "$…$",
      pattern: /\$(?!\s)([^$\n]+?)(?<!\s)\$/g,
      delimiters: {
        open: "$",
        close: "$",
        barrier: /[$\n]/g,
        openOk: (text, at) => at < text.length && !isSpaceAt(text, at),
        closeOk: (text, at) => !isSpaceAt(text, at - 1),
      },
    },
  ];
  const alphabet = ["$", "$$", "\\", "[", "]", "(", ")", "\\[", "\\]", "\\(", "\\)", "a", " ", "\n", "\r", "\u2028"];

  for (const { name, pattern, delimiters } of cases) {
    it(`matches ${name} on random text`, () => {
      const next = random(166);
      for (let round = 0; round < 4000; round++) {
        let text = "";
        const length = Math.floor(next() * 24);
        for (let k = 0; k < length; k++) text += alphabet[Math.floor(next() * alphabet.length)];
        const wrap = (body: string, whole: string) => `<${body}|${whole}>`;
        const expected = text.replace(pattern, (whole: string, body: string) => wrap(body, whole));
        expect(replaceDelimited(text, delimiters, wrap, Infinity), JSON.stringify(text)).toBe(expected);
      }
    });
  }

  const links: { name: string; pattern: RegExp; image: boolean }[] = [
    { name: "links", pattern: /\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, image: false },
    { name: "images", pattern: /!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, image: true },
  ];
  const linkAlphabet = ["[", "]", "(", ")", "![", "](", "a", "b", " ", '"', "\n", "\t", "\u0000"];
  for (const { name, pattern, image } of links) {
    it(`matches ${name} on random text`, () => {
      const next = random(138);
      for (let round = 0; round < 6000; round++) {
        let text = "";
        const length = Math.floor(next() * 28);
        for (let k = 0; k < length; k++) text += linkAlphabet[Math.floor(next() * linkAlphabet.length)];
        const wrap = (whole: string, label: string, url: string) => `<${label}|${url}|${whole}>`;
        const expected = text.replace(pattern, wrap);
        expect(replaceLinks(text, image, wrap), JSON.stringify(text)).toBe(expected);
      }
    });
  }

  it("leaves a formula longer than the ceiling as text", () => {
    const long = "x".repeat(MATH_MAX + 1);
    expect(dollarMath(`\\[${long}\\]`)).toBe(`\\[${long}\\]`);
    expect(dollarMath(`\\[${"x".repeat(MATH_MAX)}\\]`)).toBe(`$$${"x".repeat(MATH_MAX)}$$`);
    expect(renderMarkdown(`$$${long}$$`)).not.toContain("md-math");
    expect(renderMarkdown(`$${long}$`)).not.toContain("md-math");
    expect(renderMarkdown(["$$", long, "$$"].join("\n"))).not.toContain("md-math");
    expect(renderMarkdown(["$$", "a", "$$"].join("\n"))).toContain('<span class="md-math" data-display="true">a</span>');
  });
});

describe("math and links in Markdown stay linear (gap 166)", () => {
  // Generous for a loaded CI runner: before the fix each of these ran for
  // minutes.
  const LIMIT_MS = 2000;

  it("renders 1 MB of unclosed $$ lines fast", () => {
    const text = Array(MB / 4).fill("$$a").join("\n");
    expect(timed(() => renderMarkdown(text))).toBeLessThan(LIMIT_MS);
  });

  it("renders a 1 MB paragraph of unclosed $$ fast", () => {
    const text = "$$a ".repeat(MB / 4);
    expect(timed(() => renderMarkdown(text))).toBeLessThan(LIMIT_MS);
  });

  it("rewrites 1 MB of \\[ and of \\( openers fast", () => {
    expect(timed(() => dollarMath("\\[".repeat(MB / 2)))).toBeLessThan(LIMIT_MS);
    expect(timed(() => dollarMath("\\(".repeat(MB / 2)))).toBeLessThan(LIMIT_MS);
    expect(timed(() => dollarMath("\\[".repeat(MB / 4) + "\\]"))).toBeLessThan(LIMIT_MS);
  });

  it("renders 1 MB of unclosed link and image openers fast", () => {
    expect(timed(() => renderMarkdown("[b ".repeat(MB / 3)))).toBeLessThan(LIMIT_MS);
    expect(timed(() => renderMarkdown("![b ".repeat(MB / 4)))).toBeLessThan(LIMIT_MS);
    expect(timed(() => renderMarkdown("[a](b".repeat(MB / 5)))).toBeLessThan(LIMIT_MS);
    expect(timed(() => renderMarkdown("[a](b \"".repeat(MB / 7)))).toBeLessThan(LIMIT_MS);
  });

  it("renders a 1 MB bare URL of dots fast", () => {
    expect(timed(() => renderMarkdown(`http://${".".repeat(MB)}a`))).toBeLessThan(LIMIT_MS);
  });

  it("formats a long answer of unclosed openers fast in the Chat", () => {
    const text = Array(MB / 32).fill("$$a \\[b \\(c [d").join("\n");
    expect(timed(() => answerHtml(text))).toBeLessThan(LIMIT_MS * 2);
  });

  it("still renders the math around an unclosed run", () => {
    const html = renderMarkdown(["$$a", "$$b", "", "$$", "x^2", "$$", "", "then $y$ and $$z$$"].join("\n"));
    const formulas = Array.from(html.matchAll(/<span class="md-math" data-display="(\w+)">([^<]*)<\/span>/g))
      .map((m) => [m[1], m[2]]);
    expect(formulas).toEqual([["true", "x^2"], ["false", "y"], ["true", "z"]]);
    expect(dollarMath("a \\[ b \\( c \\) d")).toBe("a \\[ b $c$ d");
  });
});
