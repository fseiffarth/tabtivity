/**
 * The wide file list's hand-set column widths (useFileTreeColumns): a grip
 * drag sets the column's width as a CSS custom property on the list root,
 * persists it for every list, and a double-click gives the default back.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { act, render } from "@testing-library/react";
import {
  FILE_TREE_COLUMN_WIDTHS_KEY,
  MAX_COLUMN_PX,
  MIN_COLUMN_PX,
  columnWidthStyle,
  parseColumnWidths,
  reloadFileTreeColumnWidthsForTests,
  useFileTreeColumns,
  type FileTreeColumn,
} from "../../components/files/useFileTreeColumns";

function Harness({ col = "git" }: { col?: FileTreeColumn }) {
  const { style, onGripPointerDown, resetColumn } = useFileTreeColumns();
  return (
    <div data-testid="root" style={style}>
      <div className="file-cols">
        <span
          data-testid="grip"
          onPointerDown={(e) => onGripPointerDown(col, e)}
          onDoubleClick={() => resetColumn(col)}
        />
      </div>
    </div>
  );
}

function pointer(el: Element, type: string, clientX: number) {
  // jsdom has no PointerEvent; the hook reads only button / clientX.
  const ev = new MouseEvent(type, { bubbles: true, button: 0, clientX });
  Object.defineProperty(ev, "pointerId", { value: 1 });
  act(() => { el.dispatchEvent(ev); });
}

describe("file tree column widths", () => {
  beforeEach(() => {
    localStorage.clear();
    reloadFileTreeColumnWidthsForTests();
  });

  it("parses only known columns and clamps them", () => {
    expect(parseColumnWidths(null)).toEqual({});
    expect(parseColumnWidths("not json")).toEqual({});
    expect(parseColumnWidths(JSON.stringify({ name: 300, git: 1, mod: 99999, size: "x", share: 50 })))
      .toEqual({ name: 300, git: MIN_COLUMN_PX, mod: MAX_COLUMN_PX });
  });

  it("leaves unset columns to the stylesheet's defaults", () => {
    expect(columnWidthStyle({})).toBeUndefined();
    expect(columnWidthStyle({ name: 320, size: 90 })).toEqual({
      "--fc-name": "minmax(120px, 320px)",
      "--fc-size": "90px",
    });
  });

  it("drags a column wider, persists it, and resets it on double-click", () => {
    const { getByTestId } = render(<Harness />);
    const grip = getByTestId("grip");
    const root = getByTestId("root");

    // jsdom computes no grid tracks, so the drag starts from the default width (110).
    pointer(grip, "pointerdown", 100);
    pointer(grip, "pointermove", 160);
    expect(root.style.getPropertyValue("--fc-git")).toBe("170px");
    // Not persisted mid-drag.
    expect(localStorage.getItem(FILE_TREE_COLUMN_WIDTHS_KEY)).toBeNull();
    pointer(grip, "pointerup", 160);
    expect(JSON.parse(localStorage.getItem(FILE_TREE_COLUMN_WIDTHS_KEY) ?? "{}")).toEqual({ git: 170 });

    act(() => { grip.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })); });
    expect(root.style.getPropertyValue("--fc-git")).toBe("");
    expect(localStorage.getItem(FILE_TREE_COLUMN_WIDTHS_KEY)).toBeNull();
  });

  // A list whose header renders these tracks (chip, action, name, git,
  // modified, size, share) in `width` px, no gaps or padding.
  function tracks(grip: Element, columns: string, width: number) {
    const header = grip.closest<HTMLElement>(".file-cols")!;
    header.style.gridTemplateColumns = columns;
    Object.defineProperty(header, "clientWidth", { value: width, configurable: true });
  }
  const stored = () => JSON.parse(localStorage.getItem(FILE_TREE_COLUMN_WIDTHS_KEY) ?? "{}");

  it("grows Name in a full list out of the columns right of it, nearest first", () => {
    const { getByTestId } = render(<Harness col="name" />);
    const grip = getByTestId("grip");
    tracks(grip, "16px 22px 200px 110px 150px 76px 120px", 694);

    pointer(grip, "pointerdown", 100);
    pointer(grip, "pointermove", 180);
    pointer(grip, "pointerup", 180);
    expect(stored()).toEqual({ name: 280, git: 48, mod: 132, size: 76 });
  });

  it("stops Name where every column right of it is at its minimum", () => {
    const { getByTestId } = render(<Harness col="name" />);
    const grip = getByTestId("grip");
    tracks(grip, "16px 22px 200px 110px 150px 76px 120px", 694);

    pointer(grip, "pointerdown", 100);
    pointer(grip, "pointermove", 600);
    pointer(grip, "pointerup", 600);
    expect(stored()).toEqual({ name: 392, git: 48, mod: 48, size: 48 });
  });

  it("takes from Share first and gives back when the pointer returns", () => {
    const { getByTestId } = render(<Harness col="name" />);
    const grip = getByTestId("grip");
    tracks(grip, "16px 22px 200px 110px 150px 76px 220px", 794);

    pointer(grip, "pointerdown", 100);
    pointer(grip, "pointermove", 240);
    pointer(grip, "pointermove", 160);
    pointer(grip, "pointerup", 160);
    expect(stored()).toEqual({ name: 260, git: 110, mod: 150, size: 76 });
  });

  it("makes up for columns that already overflow the list", () => {
    const { getByTestId } = render(<Harness col="name" />);
    const grip = getByTestId("grip");
    tracks(grip, "16px 22px 120px 250px 150px 76px 120px", 694);

    pointer(grip, "pointerdown", 100);
    pointer(grip, "pointermove", 110);
    pointer(grip, "pointerup", 110);
    expect(stored()).toEqual({ name: 130, git: 180, mod: 150, size: 76 });
  });

  it("follows a width another window stored", () => {
    const { getByTestId } = render(<Harness />);
    act(() => {
      window.dispatchEvent(new StorageEvent("storage", {
        key: FILE_TREE_COLUMN_WIDTHS_KEY,
        newValue: JSON.stringify({ mod: 200 }),
      }));
    });
    expect(getByTestId("root").style.getPropertyValue("--fc-mod")).toBe("200px");
  });
});
