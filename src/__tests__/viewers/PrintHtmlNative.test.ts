/** macOS prints the preview's document from a web view of the backend's, so
 *  what goes there must be whole and inert by itself. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { flowMarginCm, printableHtml, printHtmlNative } from "../../lib/viewers/printHtmlNative";
import { buildPrintDoc, printDocument } from "../../lib/viewers/print";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../../lib/platform", async (original) => ({
  ...(await original<object>()),
  IS_LINUX: false,
  IS_MAC: true,
  PLATFORM: "macos",
}));

const parse = (html: string) => new DOMParser().parseFromString(html, "text/html");

describe("printableHtml", () => {
  it("puts a policy without scripts or network first in the document", () => {
    const out = printableHtml(
      parse(
        '<!DOCTYPE html><html><head><meta http-equiv="refresh" content="0;url=https://x.test/">' +
          '<base href="https://x.test/"><link rel="preconnect" href="https://x.test">' +
          "<style>p{color:red}</style></head><body><p>Grüße</p><script>1</script></body></html>",
      ),
    );
    expect(out).toMatch(
      /^<!DOCTYPE html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none';/,
    );
    expect(out).not.toMatch(/<script|<base|<link|refresh|x\.test/);
    expect(out).toContain("<style>p{color:red}</style>");
    expect(out).toContain("<p>Grüße</p>");
  });

  it("carries a blob image as data, and leaves the preview's own alone", () => {
    const doc = parse('<!DOCTYPE html><img src="blob:one"><img src="blob:broken"><img src="data:image/gif;base64,AA">');
    const [one] = Array.from(doc.images);
    Object.defineProperty(one, "naturalWidth", { value: 20 });
    Object.defineProperty(one, "naturalHeight", { value: 10 });
    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage } as never);
    vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/png;base64,ONE");
    const srcs = Array.from(parse(printableHtml(doc)).images, (img) => img.getAttribute("src"));
    expect(srcs).toEqual(["data:image/png;base64,ONE", null, "data:image/gif;base64,AA"]);
    expect(drawImage).toHaveBeenCalledWith(one, 0, 0);
    expect(one.src).toBe("blob:one");
  });
});

it("names the job after the document", async () => {
  vi.mocked(invoke).mockResolvedValue("sent");
  await expect(printHtmlNative(parse("<title>notes.md</title>x"), [29.7, 21])).resolves.toBe("sent");
  expect(invoke).toHaveBeenCalledWith("print_html_native", {
    html: expect.stringContaining("notes.md"),
    title: "notes.md",
    sheet: { w: 29.7, h: 21 },
  });
});

describe("Print in the preview", () => {
  const button = () => document.querySelector<HTMLButtonElement>(".print-preview-print")!;
  const open = async () => {
    void printDocument(buildPrintDoc("<p>text</p>", "", "notes.md"));
    await vi.waitFor(() => expect(button().disabled).toBe(false));
  };
  const answer = (print: () => Promise<unknown>) =>
    vi.mocked(invoke).mockImplementation((cmd) =>
      cmd === "print_html_native" ? print() : Promise.resolve({ supported: false, jobs: [] }),
    );
  const sent = () => vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === "print_html_native");

  beforeEach(() => vi.mocked(invoke).mockReset());
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it("sends the document with its paper, and can print again after a cancel", async () => {
    answer(() => Promise.resolve("cancelled"));
    await open();
    button().click();
    await vi.waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0][1]).toMatchObject({ sheet: { w: 21, h: 29.7 } });
    expect((sent()[0][1] as { html: string }).html).toContain("app-print-options");
    await vi.waitFor(() => expect(button().disabled).toBe(false));
  });

  it("shows why a print failed instead of doing nothing", async () => {
    answer(() => Promise.reject(new Error("the print panel did not open")));
    await open();
    button().click();
    await vi.waitFor(() =>
      expect(document.querySelector(".print-progress-text")?.textContent).toContain("the print panel did not open"),
    );
    expect(button().disabled).toBe(false);
  });
});

it("hands a flowing document's margin to the print system, not a paged one's", () => {
  const flow = parse("<body><pre>x</pre></body>");
  expect(flowMarginCm(flow, 2, 50)).toBe(1);
  expect(printableHtml(flow, 1)).toContain("padding:0!important");
  expect(printableHtml(flow)).not.toContain("padding:0!important");
  expect(flowMarginCm(parse('<body><div class="print-page"></div></body>'), 2, 100)).toBe(0);
});
