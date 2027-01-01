import { describe, expect, it } from "vitest";
import { renderMarkdown, taskSourceLines, toggleTaskCheckbox } from "../../lib/viewers/markdown";

const render = (src: string) => {
  const root = document.createElement("div");
  root.innerHTML = renderMarkdown(src, { html: true });
  return root;
};

describe("raw HTML in the markdown viewer", () => {
  it("keeps HTML literal without the option", () => {
    const html = renderMarkdown("<table>\n<tr><td>x</td></tr>\n</table><!-- c -->");
    expect(html).not.toContain("<table>");
    expect(html).toContain("&lt;!-- c --&gt;");
  });

  it("renders a README layout table with Markdown in its cells", () => {
    const root = render(
      '<table>\n<tr>\n<td width="50%" valign="top">\n\n### One\n\n[Guide](docs/guide.md)\n\n</td>\n<td>\n\n*two*\n\n</td>\n</tr>\n</table>\n\nafter',
    );
    const cells = root.querySelectorAll("table td");
    expect(cells).toHaveLength(2);
    expect(cells[0].getAttribute("width")).toBe("50%");
    expect(cells[0].getAttribute("valign")).toBe("top");
    expect(cells[0].querySelector("h3#one")).not.toBeNull();
    expect(cells[0].querySelector("a.file-link")?.getAttribute("href")).toBe("docs/guide.md");
    expect(cells[1].querySelector("em")?.textContent).toBe("two");
    expect(root.textContent).not.toContain("<");
    expect(root.querySelector("table p:last-child")?.textContent).not.toBe("after");
  });

  it("centres a logo through the image rules", () => {
    const root = render('<p align="center">\n  <img alt="Logo" src="src/logo.svg" width="240">\n</p>');
    const img = root.querySelector("p[align=center] > img.md-img-local")!;
    expect(img.getAttribute("data-md-src")).toBe("src/logo.svg");
    expect(img.getAttribute("width")).toBe("240");
    expect(img.hasAttribute("src")).toBe(false);
  });

  it("never loads a remote image by itself", () => {
    const root = render('<img src="https://example.com/x.png" width="10">');
    expect(root.querySelector("img")).toBeNull();
    const chip = root.querySelector<HTMLElement>("span.md-img-remote")!;
    expect(chip.dataset.mdRemote).toBe("https://example.com/x.png");
    expect(chip.dataset.mdWidth).toBe("10");
  });

  it("writes only checked attributes and allowed tags", () => {
    const root = render(
      [
        '<div onclick="x()" style="position:fixed" class="file-link" data-md-task>a</div>',
        "",
        '<a href="javascript:alert(1)">b</a> <a href="jav&#x09;ascript:alert(1)">c</a>',
        "",
        '<a href="//host/x">d</a> <img src="x" onerror="x()">',
        "",
        "<script>alert(1)</script>",
        "",
        "<iframe src=x></iframe> Vec<String>",
      ].join("\n"),
    );
    expect(root.querySelector("script, iframe, [onclick], [onerror], [style], [data-md-task], div.file-link")).toBeNull();
    for (const a of root.querySelectorAll("a")) expect(a.hasAttribute("href")).toBe(false);
    expect(root.textContent).toContain("<script>alert(1)</script>");
    expect(root.textContent).toContain("Vec<String>");
  });

  it("leaves HTML in code alone and reads character references", () => {
    const root = render("`<br> <!-- c -->` a&nbsp;b\n\n```\n<b>x</b> <!-- y -->\n```");
    expect(root.querySelector("p > code")?.textContent).toBe("<br> <!-- c -->");
    expect(root.querySelector("p")?.textContent).toContain("a\u00a0b");
    expect(root.querySelector("pre")?.textContent).toBe("<b>x</b> <!-- y -->");
  });

  it("hides comments and toggles the task the preview shows", () => {
    const src = "<!--\n- [ ] hidden\n-->\n- [ ] shown";
    const root = render(src);
    expect(root.textContent).not.toContain("hidden");
    expect(root.querySelectorAll("input[data-md-task]")).toHaveLength(1);
    expect(toggleTaskCheckbox(src, 0, { html: true })).toBe("<!--\n- [ ] hidden\n-->\n- [x] shown");
    expect(taskSourceLines(src)).toHaveLength(2);
  });

  it("keeps an unclosed comment as text", () => {
    expect(render("a <!-- b\n\nc").textContent).toContain("<!-- b");
  });

  it.each([
    "<a ".repeat(50_000),
    '<a x="'.repeat(30_000),
    `<a${" ".repeat(200_000)}`,
    "<!--".repeat(50_000),
    "`<!-- ".repeat(30_000),
  ])("stays linear on hostile input %#", (src) => {
    // The renderer alone: jsdom's own DOM building is slow on long input.
    const start = performance.now();
    renderMarkdown(src, { html: true });
    expect(performance.now() - start).toBeLessThan(2500);
  });
});
