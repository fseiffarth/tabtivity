/**
 * No accent stripe on one edge of an element (user, 2027-01-02): a 2 px or
 * thicker border or inset line on a single side, used to mark a state, a
 * notice or an identity. A state is a tint of the whole surface or an even
 * outline (docs/context/desktop_ui_system.md, "No edge stripes").
 *
 * What stays is a line that IS the thing drawn: where a drop lands, the
 * current time, a spinner's arc, a glyph. Those are named below.
 */
import { describe, it, expect } from "vitest";
// @ts-expect-error node:fs has no type declarations in this project (no @types/node)
import { readFileSync, readdirSync } from "node:fs";
import { readAppStylesheet } from "../helpers/cssCorpus";

const ALLOWED: RegExp[] = [
  /spinner|progress/, // an arc
  /drop-(before|after)|paste-preview-line|timeline-indicator/, // where a drop lands
  /now-line|timeline-now|usage-week/, // a moment on a time axis
  /scrollbar|slider/, // a transparent inset, not a line
  /\.tab\.stopped \.tab-label::before|view-caret/, // glyphs
];

const SIDE = /border-(?:left|right|top|bottom|(?:inline|block)-(?:start|end))\s*:\s*([^;]+)/g;
const SIDE_WIDTH = /border-(?:left|right|top|bottom)-width\s*:\s*([\d.]+)px/g;
const INSET = /inset\s+(-?[\d.]+)(?:px)?\s+(-?[\d.]+)(?:px)?(?![\d.]*%)/g;

function stripes(css: string): string[] {
  const out: string[] = [];
  const rule = /([^{};]+)\{([^{}]*)\}/g;
  for (const [, selector, body] of css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(rule)) {
    const name = selector.trim().replace(/\s+/g, " ");
    if (ALLOWED.some((ok) => ok.test(name))) continue;
    const border = [...body.matchAll(SIDE)].some(
      ([, value]) => parseFloat(value) >= 2 && !/\btransparent\s*$/.test(value.trim()),
    );
    const width = [...body.matchAll(SIDE_WIDTH)].some(([, px]) => Number(px) >= 2);
    const inset = [...body.matchAll(INSET)].some(([, x, y]) => Math.abs(Number(x)) >= 2 || Math.abs(Number(y)) >= 2);
    if (border || width || inset) out.push(name);
  }
  return out;
}

describe("no edge stripes", () => {
  it("finds the shapes it guards against", () => {
    expect(stripes(".a { border-left: 3px solid var(--accent); }")).toEqual([".a"]);
    expect(stripes(".a { box-shadow: inset 0 -2px 0 var(--accent); }")).toEqual([".a"]);
    expect(stripes(".a { border: 1px solid red; border-left-width: 3px; }")).toEqual([".a"]);
    expect(stripes(".a { border-bottom: 3px solid transparent; box-shadow: inset 0 0 0 2px red; }")).toEqual([]);
    expect(stripes(".a { border-top: 1px solid var(--border-subtle); }")).toEqual([]);
  });

  it("the desktop has none", () => {
    expect(stripes(readAppStylesheet())).toEqual([]);
    expect(stripes(readFileSync("src/components/files/QuickOpen.css", "utf8"))).toEqual([]);
  });

  it("the phone has none", () => {
    const sheets = (readdirSync("mobile-web/src") as string[]).filter((name) => name.endsWith(".css"));
    expect(sheets.length).toBeGreaterThan(0);
    for (const name of sheets) expect(stripes(readFileSync(`mobile-web/src/${name}`, "utf8")), name).toEqual([]);
  });
});
