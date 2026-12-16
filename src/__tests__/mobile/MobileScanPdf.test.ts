import { describe, expect, it } from "vitest";
import { PDFDocument } from "pdf-lib";
import { buildScanPdf, scanBaseName, scanFileName, scanPageSize } from "../../../mobile-web/src/scan/scanPdf";

/** A header-only baseline JPEG of this size: all pdf-lib reads is the SOF. */
function jpeg(width: number, height: number): Uint8Array {
  return Uint8Array.from([
    0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, height >> 8, height & 255, width >> 8, width & 255, 0x01, 0x01, 0x11, 0x00,
    0xff, 0xd9,
  ]);
}
const near = (a: [number, number], b: [number, number]) => {
  expect(a[0]).toBeCloseTo(b[0], 2);
  expect(a[1]).toBeCloseTo(b[1], 2);
};

describe("scanPageSize", () => {
  it("snaps to A4 and Letter in both orientations", () => {
    near(scanPageSize(2100, 2970), [595.28, 841.89]);
    near(scanPageSize(2970, 2100), [841.89, 595.28]);
    near(scanPageSize(2125, 2750), [612, 792]);
    near(scanPageSize(2750, 2125), [792, 612]);
  });
  it("snaps within 3 % and not beyond", () => {
    near(scanPageSize(1000, Math.round(1000 * 1.4143 * 1.025)), [595.28, 841.89]);
    const out = scanPageSize(1000, Math.round(1000 * 1.4143 * 1.05));
    expect(out[0]).toBeCloseTo(595.28, 2);
    expect(out[1]).toBeCloseTo(595.28 * 1.4143 * 1.05, 0);
  });
  it("makes a custom page with a 595.28 pt short side", () => {
    near(scanPageSize(1000, 2000), [595.28, 1190.56]);
    near(scanPageSize(2000, 1000), [1190.56, 595.28]);
    near(scanPageSize(1000, 1000), [595.28, 595.28 * 1]);
  });
  it("caps the long side at 14400 pt", () => {
    near(scanPageSize(100, 10000), [595.28, 14400]);
  });
});

describe("buildScanPdf", () => {
  it("refuses zero pages", async () => {
    await expect(buildScanPdf([])).rejects.toThrow();
  });
  it("writes one page per scan at its size", async () => {
    const bytes = await buildScanPdf([
      { jpeg: jpeg(210, 297), width: 210, height: 297 },
      { jpeg: jpeg(40, 20), width: 40, height: 20 },
    ]);
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBe(2);
    const a = doc.getPage(0).getSize();
    expect(a.width).toBeCloseTo(595.28, 2);
    expect(a.height).toBeCloseTo(841.89, 2);
    const b = doc.getPage(1).getSize();
    expect(b.width).toBeCloseTo(1190.56, 1);
    expect(b.height).toBeCloseTo(595.28, 2);
  });
  it("sets title, producer and dates", async () => {
    const now = new Date("2026-12-14T15:32:00Z");
    const bytes = await buildScanPdf([{ jpeg: jpeg(10, 14), width: 10, height: 14 }], { title: "Receipt", now });
    const doc = await PDFDocument.load(bytes, { updateMetadata: false });
    expect(doc.getTitle()).toBe("Receipt");
    expect(doc.getProducer()).toBeTruthy();
    expect(doc.getCreator()).toBe(doc.getProducer());
    expect(doc.getCreationDate()?.getTime()).toBe(Math.floor(now.getTime() / 1000) * 1000);
    expect(doc.getModificationDate()?.getTime()).toBe(Math.floor(now.getTime() / 1000) * 1000);
  });
  it("leaves the title out when none is given", async () => {
    const bytes = await buildScanPdf([{ jpeg: jpeg(10, 14), width: 10, height: 14 }]);
    expect((await PDFDocument.load(bytes, { updateMetadata: false })).getTitle()).toBeUndefined();
  });
});

describe("scanBaseName", () => {
  it("pads the local date and time", () => {
    expect(scanBaseName(new Date(2026, 11, 4, 3, 5))).toBe("Scan 2026-12-04 0305");
    expect(scanBaseName(new Date(2026, 11, 14, 15, 32), "Scan")).toBe("Scan 2026-12-14 1532");
  });
  it("takes a translated prefix", () => {
    expect(scanBaseName(new Date(2026, 0, 2, 9, 7), "Scanner")).toBe("Scanner 2026-01-02 0907");
  });
});

describe("scanFileName", () => {
  it("adds .pdf and trims", () => {
    expect(scanFileName("  Invoice  ", "x")).toBe("Invoice.pdf");
  });
  it("strips path separators and reserved characters", () => {
    expect(scanFileName("a/b\\c", "x")).toBe("a b c.pdf");
    expect(scanFileName('a:b*c?"d<e>f|g', "x")).not.toMatch(/[\\/:*?"<>|]/);
    expect(scanFileName("../../etc/passwd", "x")).toBe("etc passwd.pdf");
  });
  it("strips control characters, leading dots and extra whitespace", () => {
    expect(scanFileName("a\u0000b\nc", "x")).toBe("a b c.pdf");
    expect(scanFileName("...hidden", "x")).toBe("hidden.pdf");
    expect(scanFileName("a   b \t c", "x")).toBe("a b c.pdf");
  });
  it("does not double a typed .pdf", () => {
    expect(scanFileName("Report.PDF", "x")).toBe("Report.pdf");
    expect(scanFileName("Report.pdf", "x")).toBe("Report.pdf");
  });
  it("falls back, sanitized, when nothing is left", () => {
    expect(scanFileName("", "Scan 2026-12-14 1532")).toBe("Scan 2026-12-14 1532.pdf");
    expect(scanFileName(" ../ ", "a/b")).toBe("a b.pdf");
    expect(scanFileName(".pdf", "Fallback")).toBe("Fallback.pdf");
  });
  it("caps the stem at 120 characters", () => {
    const out = scanFileName("a".repeat(300), "x");
    expect(out).toBe(`${"a".repeat(120)}.pdf`);
  });
  it("keeps unicode names", () => {
    expect(scanFileName("Rechnung für Müller 日本語", "x")).toBe("Rechnung für Müller 日本語.pdf");
  });
});
