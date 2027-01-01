/** A long path in a hover card wraps after its separators, on Windows too. */
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import { BreakablePath } from "../../components/common/BreakablePath";
import { readAppStylesheet } from "../helpers/cssCorpus";

describe("BreakablePath", () => {
  it.each([
    ["/home/me/proj", "/<wbr>home/<wbr>me/<wbr>proj"],
    ["C:\\Users\\me\\proj", "C:\\<wbr>Users\\<wbr>me\\<wbr>proj"],
    ["\\\\srv\\share", "\\\\<wbr>srv\\<wbr>share"],
    ["proj", "proj"],
  ])("offers a break after each separator of %s", (path, html) => {
    const { container } = render(<BreakablePath path={path} />);
    expect(container.innerHTML).toBe(html);
    expect(container.textContent).toBe(path);
  });

  it("the hover card lets the path row wrap", () => {
    const rule = /\.pill-popup-path \{([^}]*)\}/.exec(readAppStylesheet())?.[1] ?? "";
    expect(rule).toMatch(/white-space: normal/);
    expect(rule).not.toMatch(/text-overflow|direction: rtl/);
  });
});
