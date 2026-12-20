import { describe, expect, it, vi } from "vitest";

vi.mock("../../components/embed/FileViewerPane", () => ({ FileViewerPane: () => null }));

import { shellFileUses } from "../../components/terminal/TerminalReaderFiles";

describe("shellFileUses", () => {
  it("counts a file a command wrote as changed, one it printed as read, by full path", () => {
    const uses = shellFileUses([
      { command: "sed -n 1,40p tex/common/theme.sty" },
      { command: "cd tex/lecture && sed -i 's/usetheme{A}/usetheme[169]{A}/' preamble.tex" },
      { command: "python3 fix.py > tex/common/theme.sty" },
    ], "/proj");
    expect(uses.get("/proj/tex/common/theme.sty")).toBe("changed");
    expect(uses.get("/proj/tex/lecture/preamble.tex")).toBe("changed");
  });

  it("keeps changed over a later read, and leaves folders out", () => {
    const uses = shellFileUses([
      { command: "sed -i 's/a/b/' notes.md" },
      { command: "cat notes.md && mkdir build" },
    ], "/proj");
    expect(uses.get("/proj/notes.md")).toBe("changed");
    expect(uses.has("/proj/build")).toBe(false);
  });

  it("names a file only read as read", () => {
    expect(shellFileUses([{ command: "head -n 20 src/main.rs" }], "/proj").get("/proj/src/main.rs")).toBe("read");
  });
});
