/**
 * An agent's HTML file on the phone: drawn in the viewer with its scripts
 * off, opened in the browser's tab as a sandboxed page (`?page=`, host.rs
 * `as_page`). A page that loads from outside asks first; a dismissal opens it
 * all the same, with nothing loaded from outside.
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OutboxViewer } from "../../../mobile-web/src/components/OutboxViewer";
import { isHtmlPage, outsideHosts, pageUrl } from "../../../mobile-web/src/htmlPage";

const PAGE = { name: "chart.html", kind: "text/plain; charset=utf-8", size: 400, modified: 1_790_000_000 };

describe("outsideHosts", () => {
  it("names the hosts a page loads from, once each, in order", () => {
    const html = `<!doctype html>
      <link rel="stylesheet" href="https://fonts.example.com/css?family=A">
      <script src="https://cdn.example.net/chart.js"></script>
      <img src="//img.example.org/a.png">
      <style>@import "https://styles.example.io/x.css"; body { background: url('https://cdn.example.net/bg.png') }</style>
      <script type="module">import x from "https://esm.example.dev/x.js"; fetch("https://api.example.app/data")</script>`;
    expect(outsideHosts(html)).toEqual([
      "fonts.example.com", "cdn.example.net", "img.example.org", "styles.example.io", "esm.example.dev", "api.example.app",
    ]);
  });

  it("leaves out links to tap, relative and inline addresses", () => {
    const html = `<a href="https://docs.example.com/">docs</a><img src="pic.png"><img src="data:image/png;base64,AA=="><script>const x = 1;</script>`;
    expect(outsideHosts(html)).toEqual([]);
  });
});

describe("isHtmlPage and pageUrl", () => {
  it("takes an .html or .htm text, by the name it was sent as", () => {
    expect(isHtmlPage(PAGE)).toBe(true);
    expect(isHtmlPage({ ...PAGE, name: "123-x.bin", original: "Report.HTM" })).toBe(true);
    expect(isHtmlPage({ ...PAGE, name: "notes.txt" })).toBe(false);
    expect(isHtmlPage({ ...PAGE, kind: "application/octet-stream" })).toBe(false);
  });

  it("adds the mode to either kind of file URL", () => {
    expect(pageUrl("/api/v1/tabs/t/inbox/a.html", "offline")).toBe("/api/v1/tabs/t/inbox/a.html?page=1");
    expect(pageUrl("/api/v1/projects/p/files/raw?f=tok", "net")).toBe("/api/v1/projects/p/files/raw?f=tok&page=net");
  });
});

describe("OutboxViewer · an HTML file", () => {
  let body = "";
  let opened: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    opened = vi.fn();
    vi.stubGlobal("open", opened);
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith("/open-ticket")) {
        const { url } = JSON.parse(String(init?.body)) as { url: string };
        return new Response(JSON.stringify({ url: `${url}&ticket=T` }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response(body, { status: 200 });
    }));
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("draws the page in a script-free frame under its own policy, and Source shows the text", async () => {
    body = "<!doctype html><h1>Results</h1><script>alert(1)</script>";
    render(<OutboxViewer scope={{ tab: "t1" }} file={PAGE} onClose={() => {}} />);
    const frame = await screen.findByTitle("Preview of chart.html");
    expect(frame.getAttribute("sandbox")).toBe("");
    const doc = frame.getAttribute("srcdoc") ?? "";
    expect(doc.startsWith("<!doctype html><meta http-equiv=\"Content-Security-Policy\"")).toBe(true);
    expect(doc).toContain("<h1>Results</h1>");
    fireEvent.click(screen.getByRole("button", { name: "Source" }));
    expect(screen.queryByTitle("Preview of chart.html")).toBeNull();
    expect(screen.getByText(/<h1>Results<\/h1>/)).toBeTruthy();
  });

  it("opens a self-contained page at once, with nothing allowed from outside", async () => {
    body = "<!doctype html><script>document.title = 'x'</script>";
    render(<OutboxViewer scope={{ tab: "t1" }} file={PAGE} onClose={() => {}} />);
    await screen.findByTitle("Preview of chart.html");
    fireEvent.click(screen.getByRole("button", { name: "Open chart.html in the browser" }));
    await waitFor(() => expect(opened).toHaveBeenCalled());
    expect(String(opened.mock.calls[0][0])).toMatch(/\?v=1790000000-400&page=1&ticket=T$/);
    expect(screen.queryByRole("dialog", { name: /load from the internet/ })).toBeNull();
  });

  it("lists the outside hosts first; Allow opens with the network", async () => {
    body = `<script src="https://cdn.example.net/chart.js"></script>`;
    render(<OutboxViewer scope={{ tab: "t1" }} file={PAGE} onClose={() => {}} />);
    await screen.findByTitle("Preview of chart.html");
    fireEvent.click(screen.getByRole("button", { name: "Open chart.html in the browser" }));
    expect(await screen.findByText("cdn.example.net")).toBeTruthy();
    expect(opened).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Allow and open" }));
    await waitFor(() => expect(opened).toHaveBeenCalledTimes(1));
    expect(String(opened.mock.calls[0][0])).toContain("&page=net&ticket=T");
  });

  it("opens it without the network when the question is dismissed", async () => {
    body = `<script src="https://cdn.example.net/chart.js"></script>`;
    render(<OutboxViewer scope={{ tab: "t1" }} file={PAGE} onClose={() => {}} />);
    await screen.findByTitle("Preview of chart.html");
    fireEvent.click(screen.getByRole("button", { name: "Open chart.html in the browser" }));
    const sheet = await screen.findByRole("dialog", { name: "Let chart.html load from the internet?" });
    fireEvent.click(sheet.querySelector(".sheet-close") as Element);
    await waitFor(() => expect(opened).toHaveBeenCalledTimes(1));
    expect(String(opened.mock.calls[0][0])).toContain("&page=1&ticket=T");
    expect(screen.queryByRole("dialog", { name: "Let chart.html load from the internet?" })).toBeNull();
  });
});
