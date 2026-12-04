import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { ChatShellsIndex, shellHistory } from "../../../mobile-web/src/components/ChatShellsIndex";
import type { RunningShell } from "../../../mobile-web/src/api";

afterEach(cleanup);

// `shellsRun` as the sidecar sends it: oldest first, already masked.
const ran: RunningShell[] = [
  { command: "git status", at: "2026-12-03T10:00:00Z" },
  { command: "cargo test -q\n# then lint", description: "Run the tests", at: "2026-12-03T10:01:00Z" },
  { command: "git diff --stat", at: "2026-12-03T10:02:00Z", background: true },
  { command: "make all", at: "2026-12-03T10:03:00Z", cut: true },
];

function Strip({ shells }: { shells: RunningShell[] }) {
  const [open, setOpen] = useState(false);
  return <ChatShellsIndex shells={shells} open={open} onToggle={() => setOpen((shown) => !shown)} />;
}

const lines = () => [...document.querySelectorAll(".chat-shell-line")].map((line) => line.textContent);

describe("Phone chat: Shell commands list", () => {
  it("reverses the sidecar's history to newest first", () => {
    expect(shellHistory(ran).map((shell) => shell.command)).toEqual(["make all", "git diff --stat", "cargo test -q\n# then lint", "git status"]);
    expect(shellHistory(undefined)).toEqual([]);
  });

  it("opens from its count and groups a program run more than once, as the desktop's Data tab does", () => {
    render(<Strip shells={shellHistory(ran)} />);
    const toggle = screen.getByRole("button", { name: /Shell commands \(4\)/ });
    expect(lines()).toEqual([]);
    fireEvent.click(toggle);
    expect(lines()).toEqual(["$ make all", "▸ $ git", "$ cargo test -q"]);
    fireEvent.click(screen.getByRole("button", { name: "git: 2 commands. Show them" }));
    expect(lines()).toEqual(["$ make all", "▾ $ git", "git diff --stat", "git status", "$ cargo test -q"]);
    expect(document.body.textContent).toContain("Run the tests");
    expect(document.body.textContent).toContain("background");
  });

  it("shows a tapped command whole, and says when the desktop cut it", () => {
    render(<Strip shells={shellHistory(ran)} />);
    fireEvent.click(screen.getByRole("button", { name: /Shell commands/ }));
    const cargo = screen.getAllByRole("button").find((button) => button.textContent?.includes("cargo test"))!;
    fireEvent.click(cargo);
    expect(document.querySelector(".chat-shell-command")?.textContent).toBe("cargo test -q\n# then lint");
    fireEvent.click(cargo);
    expect(document.querySelector(".chat-shell-command")).toBeNull();
    fireEvent.click(screen.getAllByRole("button").find((button) => button.textContent?.includes("make all"))!);
    expect(document.querySelector(".chat-shell-command")?.textContent).toContain("make all…");
  });
});
