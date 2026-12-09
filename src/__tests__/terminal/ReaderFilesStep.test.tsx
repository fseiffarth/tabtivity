import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

vi.mock("../../components/embed/FileViewerPane", () => ({
  FileViewerPane: (props: { path: string }) => <div data-testid="file-viewer">{props.path}</div>,
}));

import { TerminalReaderFiles, type ReaderFile } from "../../components/terminal/TerminalReaderFiles";
import type { FileEntry } from "../../lib/viewers/fileUtils";

const at = (name: string, from: ReaderFile["from"]): ReaderFile => ({
  entry: { name, path: `/proj/${name}`, is_dir: false, size: 10, extension: ".jpg", mime: "image/jpeg" } satisfies FileEntry,
  label: name,
  from,
});
// Drawn order: agent's sends, then mentioned, then yours.
const files = [at("mine.jpg", "you"), at("b.jpg", "named"), at("sent.jpg", "agent"), at("c.jpg", "named")];
const base = { projectId: "p", visible: true, onOpenTab: () => {}, onClose: () => {} };

describe("Reader Data: ‹ n / N › steps", () => {
  it("steps through the files in the drawn order and stops at the ends", () => {
    const onPick = vi.fn();
    const { rerender } = render(<TerminalReaderFiles {...base} files={files} picked={files[2].entry} onPick={onPick} />);
    expect(screen.getByText("1 / 4", { exact: false })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Previous file in the list" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Next file in the list" }));
    expect(onPick).toHaveBeenLastCalledWith(files[1].entry);

    rerender(<TerminalReaderFiles {...base} files={files} picked={files[0].entry} onPick={onPick} />);
    expect(screen.getByText("4 / 4", { exact: false })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Next file in the list" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Previous file in the list" }));
    expect(onPick).toHaveBeenLastCalledWith(files[3].entry);
  });

  it("draws no steps for a lone file or a file the list lacks", () => {
    const { rerender } = render(<TerminalReaderFiles {...base} files={[files[0]]} picked={files[0].entry} onPick={() => {}} />);
    expect(screen.queryByRole("button", { name: "Next file in the list" })).toBeNull();
    rerender(<TerminalReaderFiles {...base} files={files} picked={{ ...files[0].entry, path: "/elsewhere/x.jpg" }} onPick={() => {}} />);
    expect(screen.queryByRole("button", { name: "Next file in the list" })).toBeNull();
  });
});
