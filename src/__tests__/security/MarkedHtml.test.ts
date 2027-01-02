/**
 * The frame an HTML file is marked in is same-origin, so that the app can read
 * its layout. These pin what makes that safe: no script token beside it, the
 * preview's policy in front of the file's bytes, and nothing left in the copy
 * that leads the frame elsewhere. The normal preview keeps `sandbox=""`.
 */
import { describe, expect, it } from "vitest";
// @ts-expect-error node:fs has no type declarations in this project (no @types/node)
import { readFileSync } from "node:fs";
import { buildMarkedDoc, fixedHeights, MARKED_SANDBOX } from "../../lib/viewers/markedHtml";
import { buildPreviewDoc, PREVIEW_CSP_TAG } from "../../lib/viewers/format";

const VIEW = [800, 1100] as const;
const read = (path: string): string => readFileSync(path, "utf8");
/** The `sandbox` attributes of a component's frames, as written. */
const sandboxes = (source: string) => [...source.matchAll(/^\s*sandbox=(.+)$/gm)].map((match) => match[1].trim());

describe("the frames' sandbox", () => {
  it("is exactly allow-same-origin while marking", () => {
    expect(MARKED_SANDBOX).toBe("allow-same-origin");
    const source = read("src/components/embed/fileViewer/HtmlMarkup.tsx");
    expect(source.match(/<iframe/g)).toHaveLength(1);
    expect(sandboxes(source)).toEqual(["{MARKED_SANDBOX}"]);
    expect(source).not.toContain("dangerouslySetInnerHTML");
  });

  it("stays empty on the normal preview", () => {
    const source = read("src/components/embed/fileViewer/TextView.tsx");
    expect(source.match(/<iframe/g)).toHaveLength(1);
    expect(sandboxes(source)).toEqual(['""']);
  });
});

describe("the marked document", () => {
  it("carries the preview's policy before any of the file's markup", () => {
    for (const html of ["<p>x</p>", "<!DOCTYPE html><html><head><title>t</title></head><body>x", "<!-- <head> --><p>x</p>"]) {
      expect(buildMarkedDoc(html, VIEW)).toMatch(new RegExp(`^(<!doctype html>)?${PREVIEW_CSP_TAG.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}<html`));
      expect(buildPreviewDoc("html", html)).toContain(PREVIEW_CSP_TAG);
    }
  });

  it("keeps the document's mode", () => {
    expect(buildMarkedDoc("<!DOCTYPE html><p>x", VIEW)).toMatch(/^<!doctype html>/);
    expect(buildMarkedDoc("<p>x", VIEW)).not.toMatch(/doctype/i);
  });

  it("drops scripts, refreshes, frames and every way out", () => {
    const out = buildMarkedDoc(
      `<meta http-equiv="refresh" content="0;url=https://evil.example/r"><base href="https://evil.example/"><link rel="preconnect" href="https://evil.example">
       <body onload="steal()"><script>steal()</script><noscript><meta http-equiv="refresh" content="0;url=https://evil.example/n">shown</noscript>
       <iframe srcdoc="<script>steal()</script>"></iframe><object data="https://evil.example"></object><embed src="https://evil.example">
       <a href="https://evil.example/a" target="_top" ping="https://evil.example/p">link</a><a href="javascript:steal()">js</a>
       <map><area href="https://evil.example/m"></map><svg><a xlink:href="https://evil.example/s"><set attributeName="href" to="#x"/><text>t</text></a></svg>
       <form action="https://evil.example/f"><button formaction="https://evil.example/g" autofocus>go</button></form>`, VIEW);
    expect(out).not.toMatch(/evil\.example|steal|<script|<iframe|<object|<embed|<base|<link|refresh|onload|target=|autofocus|attributename/i);
    // The words stay, and a link still looks like one.
    expect(out).toContain("shown");
    expect(out).toContain('<a href="about:srcdoc#">link</a>');
  });

  it("cleans a document whose elements shadow the DOM's own names", () => {
    const out = buildMarkedDoc(
      `<img name="querySelectorAll"><img name="documentElement"><img name="body"><form><input id="attributes"><input id="removeAttribute"><input id="mine"></form><script>steal()</script>`, VIEW);
    expect(out).not.toMatch(/name=|id="(attributes|removeAttribute)"|steal/);
    expect(out).toContain('id="mine"');
  });

  it("never scrolls its frame", () => {
    const out = buildMarkedDoc(`<html><body style="overflow:auto">x`, VIEW);
    expect(out).toMatch(/<html style="overflow: hidden !important;?"/);
    expect(out).toMatch(/<body style="[^"]*overflow: visible !important/);
  });
});

it("turns view heights into pixels, which cannot grow with the frame", () => {
  expect(fixedHeights(".a{height:100vh;margin:-10vh;width:50vw;top:calc(100dvh - 2.5vh);font-size:1vmin}.h-10vh{}", VIEW))
    .toBe(".a{height:1100px;margin:-110px;width:50vw;top:calc(1100px - 27.5px);font-size:8px}.h-10vh{}");
});

it("reads a long run of digits in no time", () => {
  const started = performance.now();
  const css = `.a{width:${"1".repeat(400_000)}}`;
  expect(fixedHeights(css, VIEW)).toBe(css);
  expect(performance.now() - started).toBeLessThan(1000);
});

it("drops templates, which a parser could show without readable words", () => {
  expect(buildMarkedDoc('<div><template shadowrootmode="open"><p>shown</p></template>kept</div>', VIEW)).not.toMatch(/template|shown/);
});
