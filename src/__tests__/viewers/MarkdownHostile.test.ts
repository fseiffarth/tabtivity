// Threat model gap 138: one hostile line or a deep nest must not freeze or
// crash the window that renders it.
import { describe, expect, it, vi } from "vitest";
import { MAX_NESTING, renderMarkdown } from "../../lib/viewers/markdown";
import { answerHtml, promptHtml } from "../../../mobile-web/src/terminal/answerMarkdown";

const broken = vi.hoisted(() => ({ on: false }));
vi.mock("../../lib/viewers/markdown", async (importActual) => {
  const actual = await importActual<typeof import("../../lib/viewers/markdown")>();
  return {
    ...actual,
    renderMarkdown: (...args: Parameters<typeof actual.renderMarkdown>) => {
      if (broken.on) throw new RangeError("Maximum call stack size exceeded");
      return actual.renderMarkdown(...args);
    },
  };
});

/** Far above what a linear pass needs on a loaded CI runner, far below what
 *  the backtracking patterns took. */
const LIMIT_MS = 2500;

function timed(src: string): string {
  const start = performance.now();
  const html = renderMarkdown(src);
  expect(performance.now() - start).toBeLessThan(LIMIT_MS);
  return html;
}

const text = (html: string) => {
  const template = document.createElement("template");
  template.innerHTML = html;
  return template.content.textContent ?? "";
};

describe("hostile Markdown", () => {
  it("reads a heading with a long run of spaces in linear time", () => {
    const gap = " ".repeat(5000);
    expect(timed(`# a${gap}b`)).toBe(`<h1 id="a-b">a${gap}b</h1>`);
  });

  it("keeps the closing-hash rule", () => {
    expect(renderMarkdown("## C# ##  ")).toBe('<h2 id="c">C#</h2>');
    expect(renderMarkdown("# F#")).toBe('<h1 id="f">F#</h1>');
    expect(renderMarkdown("# #")).toBe("<h1></h1>");
  });

  it.each([
    ["a fence", "`".repeat(200_000) + "\u2028"],
    ["a list item", `- ${" ".repeat(200_000)}x\u2028y`],
  ])("does not rescan %s holding a line separator", (_name, src) => {
    timed(src);
  });

  it("caps nested quotes and keeps their text", () => {
    const html = renderMarkdown(`${">".repeat(5000)} <deep> words`);
    expect(html.match(/<blockquote>/g)).toHaveLength(MAX_NESTING + 1);
    expect(text(html)).toContain(`${">".repeat(5000 - MAX_NESTING - 1)} <deep> words`);
    expect(html).not.toContain("<deep>");
    expect(text(answerHtml(`${"> ".repeat(5000)}words`))).toContain("words");
  });

  it("caps nested lists and keeps every item", () => {
    const src = Array.from({ length: 1500 }, (_, i) => `${" ".repeat(i)}${i % 2 ? "1." : "-"} item${i}`).join("\n");
    const html = renderMarkdown(src);
    const template = document.createElement("template");
    template.innerHTML = html;
    const items = template.content.querySelectorAll("li");
    expect(items).toHaveLength(1500);
    let deepest = 0;
    for (const item of items) {
      let depth = 0;
      for (let node: Element | null = item; node; node = node.parentElement) if (node.tagName === "LI") depth++;
      deepest = Math.max(deepest, depth);
    }
    expect(deepest).toBe(MAX_NESTING);
    expect(text(html)).toContain("item1499");
    expect(text(answerHtml(src))).toContain("item1499");
  });

  it("shows an answer or prompt as its plain text when formatting throws", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    broken.on = true;
    try {
      const source = "**bold** <img src=x onerror=alert(1)>\nnext";
      for (const format of [answerHtml, promptHtml]) {
        const html = format(source);
        expect(text(html)).toBe(source);
        expect(html).not.toContain("<img");
      }
    } finally {
      broken.on = false;
      log.mockRestore();
    }
  });
});
