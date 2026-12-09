import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";

vi.mock("../../components/embed/FileViewerPane", () => ({
  FileViewerPane: (props: { path: string }) => <div data-testid="file-viewer">{props.path}</div>,
}));
const copied = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock("../../lib/terminal/copyText", () => ({ copyText: copied }));

import { TerminalReaderFiles, shellProgramOf, shellRowsOf, type ReaderFile } from "../../components/terminal/TerminalReaderFiles";
import type { RunningShell } from "../../../mobile-web/src/api";
import type { FileEntry } from "../../lib/viewers/fileUtils";
import { useEditorJumpStore } from "../../stores/viewers/editorJump";

const entry: FileEntry = { name: "a.md", path: "/proj/a.md", is_dir: false, size: 10, extension: ".md", mime: "text/markdown" };
const file: ReaderFile = { entry, label: "a.md", from: "named" };
const base = { picked: null, projectId: "p", visible: true, onPick: () => {}, onOpenTab: () => {}, onClose: () => {} };
const newest: RunningShell = { command: "cargo test -q\n# then lint", description: "Run the tests", at: "2026-11-25T10:02:00Z" };
const older: RunningShell = { command: "git status", at: "2026-11-25T10:01:00Z", background: true };

describe("Reader Data: Shell commands section", () => {
  const list = () => screen.getByRole("listbox", { name: "Shell commands this conversation ran" });
  const options = () => within(list()).getAllByRole("option");
  const kinds = (container: HTMLElement) => [...container.querySelectorAll(".terminal-files-shell-kind")].map((el) => el.textContent);
  const lines = () => options().map((row) => row.querySelector(".terminal-files-shell-line, .terminal-files-shell-kind")?.textContent);

  it("groups the commands by what they did, under its own heading with the count", () => {
    const { container } = render(<TerminalReaderFiles {...base} files={[file]} shells={[newest, older]} />);
    const headings = [...container.querySelectorAll(".terminal-files-heading")].map((el) => el.textContent?.replace(/(untested)+$/, ""));
    expect(headings).toEqual(["Mentioned in its answers (1)", "Shell commands (2)"]);
    expect(kinds(container)).toEqual(["Scripts & tools run", "Git"]);
    // Folded, a kind previews its targets.
    expect(container.querySelector(".terminal-files-shell-preview")?.textContent).toBe("cargo test");
    fireEvent.click(options()[0]);
    expect(lines()).toEqual(["Scripts & tools run", "cargo test", "Git"]);
    expect(options()[1].textContent).toContain("-q");
    expect(options()[1].textContent).toContain("Run the tests");
    fireEvent.click(options()[2]);
    expect(options()[3].textContent).toContain("git status");
    expect(options()[3].textContent).toContain("background");
  });

  it("shows the picked command whole in the viewer half, and a file picked after it takes the half back", () => {
    const onPick = vi.fn();
    const { container } = render(<TerminalReaderFiles {...base} picked={entry} files={[file]} shells={[newest]} onPick={onPick} />);
    expect(screen.getByTestId("file-viewer")).toBeTruthy();
    fireEvent.click(options()[0]);
    fireEvent.click(options()[1]);
    expect(screen.queryByTestId("file-viewer")).toBeNull();
    expect(container.querySelector(".terminal-files-shell pre")?.textContent).toBe("cargo test -q\n# then lint");
    // The header names no file while a command is shown.
    expect(container.querySelector(".terminal-changes-head .terminal-changes-path")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Copy command" }));
    expect(copied).toHaveBeenCalledWith("cargo test -q\n# then lint");
    fireEvent.click(within(screen.getByRole("listbox", { name: "Mentioned in its answers (1)" })).getByRole("option"));
    expect(onPick).toHaveBeenCalledWith(entry);
    expect(screen.getByTestId("file-viewer")).toBeTruthy();
  });

  it("asks to pick a command when commands are all there is", () => {
    render(<TerminalReaderFiles {...base} files={[]} shells={[older]} />);
    expect(screen.getByText("No file named yet. Pick a command to see it whole.")).toBeTruthy();
  });

  it("keys a command by its stamp and its place among that stamp's, counted from the oldest", () => {
    const same = (command: string): RunningShell => ({ command, at: "t" });
    const keys = shellRowsOf([same("c"), same("b"), same("a")]).map((row) => row.key);
    expect(keys).toEqual(["shell:t#2", "shell:t#1", "shell:t#0"]);
    // A newer command arriving above keeps the others' keys.
    expect(shellRowsOf([same("d"), same("c"), same("b"), same("a")]).map((row) => row.key).slice(1)).toEqual(keys);
  });

  it("names a command's group by the program it runs", () => {
    expect(shellProgramOf("rg -n foo src")).toBe("rg");
    expect(shellProgramOf("cd /home/x/proj && git status --short")).toBe("git");
    expect(shellProgramOf("RUST_LOG=debug timeout 30 cargo test -q")).toBe("cargo");
    expect(shellProgramOf("rtk proxy cat a.ts")).toBe("cat");
    expect(shellProgramOf("scripts/gates-job.sh wait /tmp/x")).toBe("gates-job.sh");
    expect(shellProgramOf("for f in $(rg -l x); do echo $f; done")).toBe("for");
    expect(shellProgramOf("")).toBe("sh");
  });

  it("shows a file a command opened at the lines it read, and lists the files a command named", () => {
    const onPick = vi.fn();
    const shells: RunningShell[] = [
      { command: "rg -n needle src", at: "2026-11-25T10:04:00Z" },
      { command: "cd /proj && sed -n 10,20p b.ts && rm old.ts", at: "2026-11-25T10:03:00Z" },
      { command: "git status", at: "2026-11-25T10:01:00Z" },
    ];
    const { container } = render(<TerminalReaderFiles {...base} projectDir="/proj" files={[file]} shells={shells} onPick={onPick} />);
    expect(kinds(container)).toEqual(["Files opened", "Searches", "Files changed", "Git"]);
    fireEvent.click(options()[0]);
    const read = options()[1];
    expect(read.querySelector(".terminal-files-shell-line")?.textContent).toBe("b.ts");
    expect(read.textContent).toContain("lines 10–20");
    fireEvent.click(read);
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ path: "/proj/b.ts" }));
    expect(useEditorJumpStore.getState().requestsByPath["/proj/b.ts"]?.line).toBe(10);
    // Any other act shows its command, with the files it named as buttons.
    fireEvent.click(options()[2]);
    fireEvent.click(options()[3]);
    expect(container.querySelector(".terminal-files-shell pre")?.textContent).toBe("rg -n needle src");
    fireEvent.click(options()[4]);
    fireEvent.click(options()[5]);
    expect(options()[5].textContent).toContain("removed");
    expect(container.querySelector(".terminal-files-shell pre")?.textContent).toContain("rm old.ts");
    const named = within(screen.getByRole("group", { name: "Files it named" })).getAllByRole("button").map((button) => button.textContent);
    expect(named).toEqual(["b.ts", "old.ts"]);
  });

  it("searches the acts and their commands, opening every kind it found something in", () => {
    const shells: RunningShell[] = [
      { command: "rg -n needle src", at: "2026-11-25T10:04:00Z" },
      { command: "cat a.ts", at: "2026-11-25T10:03:00Z", description: "Look at the needle" },
      { command: "git status", at: "2026-11-25T10:01:00Z" },
    ];
    const { container } = render(<TerminalReaderFiles {...base} files={[]} shells={shells} />);
    const search = screen.getByRole("searchbox", { name: "Search commands, files, patterns…" });
    fireEvent.change(search, { target: { value: "needle" } });
    expect(lines()).toEqual(["Files opened", "a.ts", "Searches", "needle"]);
    expect(options()[3].textContent).toContain("in src");
    fireEvent.change(search, { target: { value: "nothing like it" } });
    expect(container.querySelector(".terminal-files-shell-none")?.textContent).toBe("No command matches.");
    fireEvent.keyDown(search, { key: "Escape" });
    expect(kinds(container)).toEqual(["Files opened", "Searches", "Git"]);
    expect(lines()).toEqual(["Files opened", "Searches", "Git"]);
  });
});
