/**
 * The phone's document scanner (`mobile-web/src/scan/`): the host hook's
 * hidden camera and photo inputs, the lazily loaded scanner view (corners,
 * clean-up, pages, Save) and the two places that offer it — the files
 * library's **Scan here** and the project ＋ sheet's **Scan a document**.
 *
 * jsdom has no canvas, so the canvas glue (`scanImage.ts`) is mocked: a photo
 * decodes to a small grey raster, and a file named `broken.heic` does not
 * decode. Corner detection is mocked so a test can say what it finds; the
 * warp and the filters run for real on the small raster. pdf-lib is left out
 * (`buildScanPdf` is mocked): the PDF's own bytes are `scanPdf`'s tests'.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Quad, Raster } from "../../../mobile-web/src/scan/types";

const W = 40;
const H = 30;

const scanMock = vi.hoisted(() => ({
  detected: null as { quad: Quad; confidence: number } | null,
  pdfSize: 1500,
  pdfFails: false,
  previews: 0,
}));

vi.mock("../../../mobile-web/src/scan/scanImage", () => {
  class UndecodablePhotoError extends Error {}
  const raster = (width: number, height: number): Raster => ({ data: new Uint8ClampedArray(width * height * 4).fill(128), width, height });
  return {
    WORKING_LONG_SIDE: 3000,
    DETECT_LONG_SIDE: 360,
    PAGE_QUALITY: 0.82,
    UndecodablePhotoError,
    decodePhoto: vi.fn(async (file: File) => {
      if (file.name === "broken.heic") throw new UndecodablePhotoError();
      return raster(W, H);
    }),
    downscale: vi.fn((image: Raster) => image),
    rasterToJpeg: vi.fn(async () => new Blob([new Uint8Array(400)], { type: "image/jpeg" })),
    previewUrl: vi.fn(async () => `blob:preview-${++scanMock.previews}`),
    blobBytes: vi.fn(async () => new Uint8Array([0xff, 0xd8, 0xff])),
  };
});

vi.mock("../../../mobile-web/src/scan/detect", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../mobile-web/src/scan/detect")>()),
  detectDocument: vi.fn(() => scanMock.detected),
}));

vi.mock("../../../mobile-web/src/scan/scanPdf", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../mobile-web/src/scan/scanPdf")>()),
  buildScanPdf: vi.fn(async () => {
    if (scanMock.pdfFails) throw new Error("pdf");
    return new Uint8Array(scanMock.pdfSize);
  }),
}));

import { useDocumentScanner } from "../../../mobile-web/src/scan/useDocumentScanner";
import { buildScanPdf } from "../../../mobile-web/src/scan/scanPdf";
import { goBack, resetBackStackForTests } from "../../../mobile-web/src/backStack";
import { Project } from "../../../mobile-web/src/screens/Project";
import { NAMES, storageKey } from "../../lib/brand";

const FOUND: Quad = [{ x: 4, y: 3 }, { x: 36, y: 4 }, { x: 35, y: 27 }, { x: 5, y: 26 }];

function Harness({ onDone, maxBytes }: { onDone: (file: File) => void; maxBytes?: number }) {
  const scanner = useDocumentScanner({ onDone, testId: "scan", maxBytes });
  return <><button onClick={scanner.open}>Start scan</button>{scanner.view}</>;
}

function pick(testId: string, files: File[]) {
  const input = screen.getByTestId(testId) as HTMLInputElement;
  Object.defineProperty(input, "files", { value: files, configurable: true });
  fireEvent.change(input);
}

const photo = (name = "page.jpg") => new File([new Uint8Array(10)], name, { type: "image/jpeg" });
const photos = (count: number) => Array.from({ length: count }, (_, index) => photo(`p${index + 1}.jpg`));

/** The scanner's dialog, open on the corner step with the photo shown. */
async function cornersOpen() {
  const view = await screen.findByRole("dialog", { name: "Scan" });
  await within(view).findByRole("button", { name: "Top-left corner" });
  return view;
}

/** Corners → Next → clean-up → Keep page: back on the pages step. */
async function keepPage(view: HTMLElement) {
  const next = within(view).getByRole("button", { name: "Next" }) as HTMLButtonElement;
  await waitFor(() => expect(next.disabled).toBe(false));
  fireEvent.click(next);
  const keep = await within(view).findByRole("button", { name: "Keep page" }) as HTMLButtonElement;
  await waitFor(() => expect(keep.disabled).toBe(false));
  fireEvent.click(keep);
  await within(view).findByRole("button", { name: "Add page" });
}

const thumbs = (view: HTMLElement) => [...view.querySelectorAll(".scan-thumb img")].map((img) => img.getAttribute("src"));

let clicks: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  localStorage.clear();
  scanMock.detected = null;
  scanMock.pdfSize = 1500;
  scanMock.pdfFails = false;
  scanMock.previews = 0;
  resetBackStackForTests();
  Object.assign(URL, { createObjectURL: vi.fn(() => "blob:page"), revokeObjectURL: vi.fn() });
  clicks = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  clicks.mockRestore();
  vi.unstubAllGlobals();
  resetBackStackForTests();
});

describe("Mobile document scanner", () => {
  it("opens the camera in the tap, and the scanner on the photo it returns", async () => {
    render(<Harness onDone={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Start scan" }));
    expect(clicks).toHaveBeenCalledTimes(1);
    expect(clicks.mock.instances[0]).toBe(screen.getByTestId("scan-camera"));
    const camera = screen.getByTestId("scan-camera");
    expect(camera.getAttribute("capture")).toBe("environment");
    expect(camera.getAttribute("accept")).toBe("image/*");
    expect(screen.queryByRole("dialog")).toBeNull();

    scanMock.detected = { quad: FOUND, confidence: 0.9 };
    pick("scan-camera", [photo()]);
    const view = await cornersOpen();
    expect(within(view).getByRole("heading", { name: /Corners/ })).toBeTruthy();
    expect(view.textContent).toContain("Drag the corners onto the page's corners.");
    expect((within(view).getByRole("button", { name: "Next" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("leaves nothing on screen when the camera comes back empty", async () => {
    render(<Harness onDone={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Start scan" }));
    pick("scan-camera", []);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("starts from the default frame and says so when no page was found", async () => {
    render(<Harness onDone={() => {}} />);
    pick("scan-camera", [photo()]);
    const view = await cornersOpen();
    expect(view.textContent).toContain("No page found in the photo — drag the corners onto it.");
    // `defaultQuad`: the frame inset by 6 %, so the top-left handle stands at 6 %.
    expect((within(view).getByRole("button", { name: "Top-left corner" }) as HTMLElement).style.left).toBe("6%");
  });

  it("blocks Next while the corners outline no page, until Whole photo resets them", async () => {
    render(<Harness onDone={() => {}} />);
    pick("scan-camera", [photo()]);
    const view = await cornersOpen();
    const corner = within(view).getByRole("button", { name: "Top-left corner" });
    // Shift+→ moves a focused corner 20 px: twice puts it past the top-right one.
    fireEvent.keyDown(corner, { key: "ArrowRight", shiftKey: true });
    fireEvent.keyDown(corner, { key: "ArrowRight", shiftKey: true });
    expect(within(view).getByRole("alert").textContent).toBe("These corners do not outline a page. Drag them onto the page's corners.");
    expect((within(view).getByRole("button", { name: "Next" }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(within(view).getByRole("button", { name: /Whole photo/ }));
    expect(within(view).queryByRole("alert")).toBeNull();
    expect((within(view).getByRole("button", { name: "Next" }) as HTMLButtonElement).disabled).toBe(false);
    expect((within(view).getByRole("button", { name: "Top-left corner" }) as HTMLElement).style.left).toBe("0%");
  });

  it("adds, reorders and deletes pages, and adds several from photos at once", async () => {
    render(<Harness onDone={() => {}} />);
    pick("scan-camera", [photo()]);
    let view = await cornersOpen();
    await keepPage(view);
    expect(within(view).getByRole("button", { name: "Edit page 1" })).toBeTruthy();
    expect(view.textContent).toContain("1 page");

    // The open scanner quiets what stands beside it; its own Add page must
    // still reach the inputs, so they are not among that.
    expect(screen.getByTestId("scan-camera").closest("[inert]")).toBeNull();
    expect(screen.getByTestId("scan-photos").closest("[inert]")).toBeNull();

    // Add page opens the camera in the tap; its photo goes to the corners.
    clicks.mockClear();
    fireEvent.click(within(view).getByRole("button", { name: "Add page" }));
    expect(clicks.mock.instances[0]).toBe(screen.getByTestId("scan-camera"));
    pick("scan-camera", [photo("second.jpg")]);
    view = await cornersOpen();
    await keepPage(view);
    const [first, second] = thumbs(view);
    expect(thumbs(view)).toHaveLength(2);

    fireEvent.click(within(view).getByRole("button", { name: "Move page 2 earlier" }));
    expect(thumbs(view)).toEqual([second, first]);
    expect((within(view).getByRole("button", { name: "Move page 1 earlier" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(view).getByRole("button", { name: "Delete page 1" }));
    expect(thumbs(view)).toEqual([first]);

    // Several photos at once become pages straight away, corners found.
    clicks.mockClear();
    fireEvent.click(within(view).getByRole("button", { name: "Add from photos" }));
    expect(clicks.mock.instances[0]).toBe(screen.getByTestId("scan-photos"));
    pick("scan-photos", photos(3));
    await waitFor(() => expect(thumbs(view)).toHaveLength(4));
    await waitFor(() => expect((within(view).getByRole("button", { name: "Add page" }) as HTMLButtonElement).disabled).toBe(false));
    expect(view.textContent).toContain("4 pages");
  });

  it("keeps a photo whole when several are added and no page is found in it", async () => {
    render(<Harness onDone={() => {}} />);
    // Nothing detected: nobody is shown these corners, so nothing is cut off.
    pick("scan-photos", photos(2));
    const view = await screen.findByRole("dialog", { name: "Scan" });
    await waitFor(() => expect(thumbs(view)).toHaveLength(2));
    await waitFor(() => expect((within(view).getByRole("button", { name: "Save PDF" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(within(view).getByRole("button", { name: "Save PDF" }));
    await waitFor(() => expect(vi.mocked(buildScanPdf)).toHaveBeenCalled());
    const calls = vi.mocked(buildScanPdf).mock.calls;
    const pages = calls[calls.length - 1][0];
    expect(pages.map((page) => [page.width, page.height])).toEqual([[W, H], [W, H]]);
  });

  it("re-edits a page from the list and Back returns to the list unchanged", async () => {
    render(<Harness onDone={() => {}} />);
    pick("scan-camera", [photo()]);
    const view = await cornersOpen();
    await keepPage(view);
    fireEvent.click(within(view).getByRole("button", { name: "Edit page 1" }));
    await within(view).findByRole("button", { name: "Top-left corner" });
    act(() => goBack());
    await within(view).findByRole("button", { name: "Edit page 1" });
    expect(thumbs(view)).toHaveLength(1);
  });

  it("holds at most 40 pages and says so", async () => {
    render(<Harness onDone={() => {}} />);
    pick("scan-photos", photos(41));
    const view = await screen.findByRole("dialog", { name: "Scan" });
    await waitFor(() => expect(thumbs(view)).toHaveLength(40), { timeout: 10_000 });
    await waitFor(() => expect(view.textContent).toContain("A scan holds at most 40 pages."));
    expect((within(view).getByRole("button", { name: "Add page" }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(view).getByRole("button", { name: "Add from photos" }) as HTMLButtonElement).disabled).toBe(true);
  }, 20_000);

  it("says a photo could not be opened, without a crash", async () => {
    render(<Harness onDone={() => {}} />);
    pick("scan-camera", [photo("broken.heic")]);
    const view = await screen.findByRole("dialog", { name: "Scan" });
    expect((await within(view).findByRole("alert")).textContent).toBe("This photo could not be opened. Take it again, or pick a JPEG or PNG.");
    expect(within(view).getByRole("button", { name: "Add page" })).toBeTruthy();
  });

  it("saves one PDF under the typed name, then closes", async () => {
    const onDone = vi.fn();
    render(<Harness onDone={onDone} />);
    pick("scan-camera", [photo()]);
    const view = await cornersOpen();
    await keepPage(view);
    const name = within(view).getByRole("textbox", { name: "File name" }) as HTMLInputElement;
    expect(name.value).toMatch(/^Scan \d{4}-\d\d-\d\d \d{4}$/);
    fireEvent.change(name, { target: { value: "Receipts / March" } });
    expect(view.textContent).toContain("saved as Receipts March.pdf");
    fireEvent.click(within(view).getByRole("button", { name: "Save PDF" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    const file = onDone.mock.calls[0][0] as File;
    expect(file).toBeInstanceOf(File);
    expect(file.name).toBe("Receipts March.pdf");
    expect(file.type).toBe("application/pdf");
    expect(file.size).toBe(1500);
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Scan" })).toBeNull());
  });

  it("refuses a PDF past maxBytes, keeps the pages, and retries after a failure", async () => {
    const onDone = vi.fn();
    render(<Harness onDone={onDone} maxBytes={1000} />);
    pick("scan-camera", [photo()]);
    const view = await cornersOpen();
    await keepPage(view);
    scanMock.pdfFails = true;
    fireEvent.click(within(view).getByRole("button", { name: "Save PDF" }));
    expect((await within(view).findByRole("alert")).textContent).toBe("The PDF could not be made. Your pages are still here — try again.");

    scanMock.pdfFails = false;
    fireEvent.click(within(view).getByRole("button", { name: "Save PDF" }));
    await waitFor(() => expect(within(view).getByRole("alert").textContent).toContain("This PDF is 1.5 KB, more than the 1000 B this place takes. Remove some pages"));
    expect(onDone).not.toHaveBeenCalled();
    expect(thumbs(view)).toHaveLength(1);

    scanMock.pdfSize = 900;
    fireEvent.click(within(view).getByRole("button", { name: "Save PDF" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
  });

  it("steps back with Back and asks before discarding pages", async () => {
    render(<Harness onDone={() => {}} />);
    pick("scan-camera", [photo()]);
    const view = await cornersOpen();
    const next = within(view).getByRole("button", { name: "Next" });
    fireEvent.click(next);
    await within(view).findByRole("button", { name: "Keep page" });
    // Clean-up → corners.
    act(() => goBack());
    await within(view).findByRole("button", { name: "Next" });
    await keepPage(view);
    // Pages → ask.
    act(() => goBack());
    const ask = await screen.findByRole("dialog", { name: "Discard this scan?" });
    expect(ask.textContent).toContain("Its page will be lost.");
    fireEvent.click(within(ask).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Discard this scan?" })).toBeNull());
    expect(screen.getByRole("dialog", { name: "Scan" })).toBeTruthy();

    fireEvent.click(within(view).getByRole("button", { name: "Close the scanner" }));
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Discard this scan?" })).getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Scan" })).toBeNull());
  });

  it("closes without asking when Back leaves the first photo's corners", async () => {
    render(<Harness onDone={() => {}} />);
    pick("scan-camera", [photo()]);
    await cornersOpen();
    act(() => goBack());
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Scan" })).toBeNull());
  });

  it("remembers the clean-up filter for the next page and the next scan", async () => {
    render(<Harness onDone={() => {}} />);
    pick("scan-camera", [photo()]);
    const view = await cornersOpen();
    fireEvent.click(within(view).getByRole("button", { name: "Next" }));
    const keep = await within(view).findByRole("button", { name: "Keep page" }) as HTMLButtonElement;
    await waitFor(() => expect(keep.disabled).toBe(false));
    expect(within(view).getByRole("radio", { name: "Auto" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(within(view).getByRole("radio", { name: "Black and white" }));
    expect(within(view).getByRole("radio", { name: "Black and white" }).getAttribute("aria-checked")).toBe("true");
    expect(localStorage.getItem(storageKey("mobile.scanFilter"))).toBe("bw");
    await waitFor(() => expect(keep.disabled).toBe(false));
    fireEvent.click(keep);

    // The next page starts on it …
    fireEvent.click(await within(view).findByRole("button", { name: "Add page" }));
    pick("scan-camera", [photo("second.jpg")]);
    await cornersOpen();
    fireEvent.click(within(view).getByRole("button", { name: "Next" }));
    expect((await within(view).findByRole("radio", { name: "Black and white" })).getAttribute("aria-checked")).toBe("true");
    cleanup();

    // … and so does the next scan.
    render(<Harness onDone={() => {}} />);
    pick("scan-camera", [photo()]);
    const again = await cornersOpen();
    fireEvent.click(within(again).getByRole("button", { name: "Next" }));
    expect((await within(again).findByRole("radio", { name: "Black and white" })).getAttribute("aria-checked")).toBe("true");
  });
});

describe("Mobile document scanner — where it is offered", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("Scan here sends the PDF into the folder the tap was in, as an upload row", async () => {
    const SRC = { entries: [{ token: "tok-main", name: "main.rs", kind: "text/plain", size: 13, modified: 1_770_000_000 }], truncated: false, uploads: true };
    const ROOT = { entries: [{ token: "tok-src", name: "src", kind: "dir", size: 0, modified: 1_770_000_000 }], truncated: false };
    const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("/api/v1/projects/p1/files/upload?name=") && init?.method === "POST") {
        const name = new URL(url, "http://phone").searchParams.get("name") ?? "";
        return new Response(JSON.stringify({ file: { token: "tok-scan", name, kind: "application/pdf", size: 1500, modified: 1_770_000_100 } }), { status: 201 });
      }
      if (url === "/api/v1/projects/p1/outbox") return new Response(JSON.stringify({ files: [] }), { status: 200 });
      if (url === "/api/v1/projects/p1/files") return new Response(JSON.stringify(ROOT), { status: 200 });
      if (url === "/api/v1/projects/p1/files?dir=tok-src") return new Response(JSON.stringify(SRC), { status: 200 });
      if (url.startsWith("/api/v1/projects/p1/files")) return new Response(JSON.stringify({ error: "file_not_found" }), { status: 404 });
      if (url === "/api/v1/projects/p1/git") return new Response(JSON.stringify({ repo: false, worktrees: [], worktrees_total: 0, branches: [], branches_total: 0, remote_branches: [], remote_total: 0 }), { status: 200 });
      return new Response(JSON.stringify({ project: { id: "p1", label: "Alpha", status: "active" }, desktop_available: true, agents: [], tabs: [], files: true }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetch);
    render(<Project id="p1" back={() => {}} terminal={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Project menu" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "Alpha" })).getByRole("button", { name: "Open the project's files" }));
    const library = screen.getByRole("dialog", { name: "Files" });
    // No Scan here where the folder takes no uploads.
    await within(library).findByRole("button", { name: "Open the folder src" });
    expect(within(library).queryByRole("button", { name: /^Scan here/ })).toBeNull();
    fireEvent.click(within(library).getByRole("button", { name: "Open the folder src" }));

    clicks.mockClear();
    fireEvent.click(await within(library).findByRole("button", { name: /^Scan here/ }));
    expect(clicks.mock.instances[0]).toBe(screen.getByTestId("project-files-scan-camera"));
    pick("project-files-scan-camera", [photo()]);
    const view = await cornersOpen();
    // Beside the library, not inside it: the library's right swipe (up a
    // folder, or close at the root) must not hear a corner being dragged.
    expect(library.contains(view)).toBe(false);
    await keepPage(view);
    fireEvent.change(within(view).getByRole("textbox", { name: "File name" }), { target: { value: "Invoice" } });
    fireEvent.click(within(view).getByRole("button", { name: "Save PDF" }));

    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Scan" })).toBeNull());
    await waitFor(() => expect(fetch.mock.calls.some(([url, init]) => (init as RequestInit | undefined)?.method === "POST"
      && String(url) === "/api/v1/projects/p1/files/upload?name=Invoice.pdf&dir=tok-src")).toBe(true));
    expect(await within(library).findByText("Added to src")).toBeTruthy();
    expect(within(library).getByRole("button", { name: "Undo adding Invoice.pdf" })).toBeTruthy();
  });

  it("the ＋ sheet's Scan a document sends the PDF into the project inbox", async () => {
    const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/inbox") && init?.method === "POST") {
        const name = new URL(url, "http://phone").searchParams.get("name") ?? "";
        return new Response(JSON.stringify({ attachment: { name, reference: `${NAMES.inboxDir}/${name}`, size: 1500 } }), { status: 201 });
      }
      return new Response(JSON.stringify({
        project: { id: "p", label: "Alpha", status: "active", live_sessions: 1 },
        desktop_available: true,
        tabs: [{ id: "a", label: "claude 1", kind: "agent", available: true, viewer_busy: false }],
        agents: [{ id: "claude", label: "Claude", modes: [] }],
        shells: true,
      }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetch);
    render(<Project id="p" back={() => {}} terminal={() => {}} />);
    await screen.findByText("claude 1");
    fireEvent.contextMenu(screen.getByRole("button", { name: "New tab" }));
    clicks.mockClear();
    fireEvent.click(await screen.findByRole("button", { name: /Scan a document/ }));
    expect(clicks.mock.instances[0]).toBe(screen.getByTestId("project-scan-camera"));
    expect(screen.queryByRole("dialog", { name: "New tab" })).toBeNull();

    pick("project-scan-camera", [photo()]);
    const view = await cornersOpen();
    await keepPage(view);
    fireEvent.change(within(view).getByRole("textbox", { name: "File name" }), { target: { value: "Notes" } });
    fireEvent.click(within(view).getByRole("button", { name: "Save PDF" }));

    expect(await screen.findByText(`In the project as @${NAMES.inboxDir}/Notes.pdf`)).toBeTruthy();
    const post = fetch.mock.calls.find(([url]) => String(url).includes("/inbox"));
    expect(String(post?.[0])).toBe("/api/v1/projects/p/inbox?name=Notes.pdf");
  });
});
