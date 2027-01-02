/**
 * The work blocks' step colours (`styles/step-colors.css`), on both paints:
 * every ink stays readable on the surfaces it is drawn on, and the two paints
 * declare the same tokens, so a kind added to one is not left dark on light.
 */
import { describe, expect, it } from "vitest";
// @ts-expect-error node:fs has no type declarations in this project (no @types/node)
import { readFileSync } from "node:fs";

const css: string = readFileSync("src/styles/step-colors.css", "utf8");
const block = (from: string) => {
  const start = css.indexOf(from);
  expect(start).toBeGreaterThan(-1);
  return Object.fromEntries([...css.slice(start, css.indexOf("}", start)).matchAll(/(--step-[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2]]));
};
const night = block(":root {");
const day = block(":root:is(");

const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
const inks = (tokens: Record<string, string>) => Object.entries(tokens).filter(([name]) => !["--step-note", "--step-ask-fill"].includes(name));

describe("the step colours", () => {
  it("declares the same tokens on both paints", () => {
    expect(Object.keys(day).sort()).toEqual(Object.keys(night).sort());
  });

  it.each([["light", day, ["#ffffff", "#faf9fe", "#f7f9fc", "#f6f4ee"]], ["dark", night, ["#000000", "#0b121e", "#141920", "#1b222b"]]] as const)(
    "keeps every ink at 4.5:1 on the %s surfaces", (_paint, tokens, surfaces) => {
      const faint = inks(tokens).flatMap(([name, ink]) => surfaces.filter((surface) => contrast(ink, surface) < 4.5).map((surface) => `${name} on ${surface}`));
      expect(faint).toEqual([]);
    });
});
