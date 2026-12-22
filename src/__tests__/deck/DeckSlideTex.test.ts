/**
 * Tests for `lib/viewers/deck/slideTex` — finding the Beamer frame behind a
 * SyncTeX line and splicing an edited copy back in.
 */
import { describe, expect, it } from "vitest";
import { frameAt, frameDraft, framesIn, replaceFrame } from "../../lib/viewers/deck/slideTex";

const SRC = [
  "\\documentclass{beamer}", // 1
  "\\begin{document}", // 2
  "\\begin{frame}{One}", // 3
  "  First", // 4
  "\\end{frame}", // 5
  "% \\begin{frame}{Commented}", // 6
  "", // 7
  "  \\begin {frame}[fragile]{Two}", // 8
  "  Second % \\end{frame} in a comment", // 9
  "  \\end{frame}", // 10
  "\\end{document}", // 11
].join("\n");

describe("framesIn", () => {
  it("pairs begins and ends outside comments", () => {
    const frames = framesIn(SRC);
    expect(frames.map((f) => [f.line, f.endLine])).toEqual([
      [3, 5],
      [8, 10],
    ]);
    expect(frames[0].text).toBe("\\begin{frame}{One}\n  First\n\\end{frame}");
  });

  it("drops an unclosed frame", () => {
    expect(framesIn("\\begin{frame}\nx\n\\begin{frame}\ny\n\\end{frame}").map((f) => f.line)).toEqual([3]);
  });
});

describe("frameAt", () => {
  it("finds the frame a body line, the begin line or the end line belongs to", () => {
    expect(frameAt(SRC, 4)?.line).toBe(3);
    expect(frameAt(SRC, 3)?.line).toBe(3);
    expect(frameAt(SRC, 5)?.line).toBe(3);
    // The begin line's indentation comes before `\begin`.
    expect(frameAt(SRC, 8)?.line).toBe(8);
    expect(frameAt(SRC, 9)?.line).toBe(8);
  });

  it("answers null outside every frame", () => {
    expect(frameAt(SRC, 1)).toBeNull();
    expect(frameAt(SRC, 7)).toBeNull();
    expect(frameAt(SRC, 11)).toBeNull();
    expect(frameAt(SRC, 0)).toBeNull();
    expect(frameAt(SRC, 99)).toBeNull();
  });
});

describe("replaceFrame", () => {
  it("splices the draft in place of the frame", () => {
    const span = frameAt(SRC, 4)!;
    const next = replaceFrame(SRC, span, "\\begin{frame}{Uno}\n  Primero\n\\end{frame}");
    expect(next).not.toBeNull();
    expect(next!.split("\n").slice(2, 5)).toEqual(["\\begin{frame}{Uno}", "  Primero", "\\end{frame}"]);
    expect(next!.split("\n").slice(5)).toEqual(SRC.split("\n").slice(5));
  });

  it("refuses when the file no longer holds the frame as read", () => {
    const span = frameAt(SRC, 4)!;
    const edited = SRC.replace("First", "Changed elsewhere");
    expect(replaceFrame(edited, span, "x")).toBeNull();
  });

  it("keeps CRLF line endings", () => {
    const crlf = SRC.replace(/\n/g, "\r\n");
    const span = frameAt(crlf, 4)!;
    expect(frameDraft(span)).toBe("\\begin{frame}{One}\n  First\n\\end{frame}");
    const next = replaceFrame(crlf, span, "\\begin{frame}{One}\n  Edited\n\\end{frame}")!;
    expect(next).toContain("\\begin{frame}{One}\r\n  Edited\r\n\\end{frame}");
    expect(next.replace(/\r\n/g, "")).not.toContain("\n");
  });
});
