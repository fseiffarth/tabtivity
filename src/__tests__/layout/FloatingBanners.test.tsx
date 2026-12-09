/**
 * Notices that come and go while the user works float over the content from a
 * zero-height anchor (common/FloatingBanners.tsx), so showing one never moves
 * the text or rows under the cursor. These pin the two halves that make that
 * true: the anchor takes no room in the flex column, and each notice is its
 * own floating item (nothing at all when there is no notice).
 */
import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { FloatingBanners } from "../../components/common/FloatingBanners";
import { readAppStylesheet } from "../helpers/cssCorpus";

const CSS = readAppStylesheet().replace(/\/\*[\s\S]*?\*\//g, "");

function ruleBody(selector: string): string {
  const at = CSS.indexOf(`${selector} {`);
  expect(at, selector).toBeGreaterThan(-1);
  return CSS.slice(at, CSS.indexOf("}", at));
}

describe("FloatingBanners", () => {
  it("renders the anchor with no stack when no notice is shown", () => {
    const { container } = render(
      <FloatingBanners>
        {false}
        {null}
      </FloatingBanners>,
    );
    const anchor = container.querySelector(".float-banners");
    expect(anchor).not.toBeNull();
    expect(anchor?.querySelector(".float-banners-stack")).toBeNull();
  });

  it("wraps each shown notice in its own item, in order", () => {
    const { container } = render(
      <FloatingBanners placement="bottom" align="stretch">
        <div key="a">first</div>
        {false}
        <div key="b">second</div>
      </FloatingBanners>,
    );
    const anchor = container.querySelector(".float-banners");
    expect(anchor?.className).toContain("float-banners--bottom");
    expect(anchor?.className).toContain("float-banners--stretch");
    const items = [...container.querySelectorAll(".float-banners-item")].map((el) => el.textContent);
    expect(items).toEqual(["first", "second"]);
  });

  it("takes no room in the flow and floats its stack", () => {
    const anchor = ruleBody(".float-banners");
    expect(anchor).toMatch(/height:\s*0/);
    expect(anchor).toMatch(/position:\s*relative/);
    expect(ruleBody(".float-banners-stack")).toMatch(/position:\s*absolute/);
    // An item whose banner rendered nothing leaves no framed box behind.
    expect(CSS).toMatch(/\.float-banners \.float-banners-item:empty\s*\{\s*display:\s*none/);
  });
});
