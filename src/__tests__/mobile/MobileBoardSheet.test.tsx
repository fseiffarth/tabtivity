/**
 * The project screen's read-only Board (`BoardSheet`, Board in the drawer):
 * the project's tab messages in one timeline (a direct message, a post to all
 * with who read it, the user's own, an app event), the file claims, and the
 * states the host can answer with — the switch off, an unreadable file, a host
 * older than the route. It never writes: no request other than the one GET.
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MobileBoard } from "../../../mobile-web/src/api";
import { BoardSheet } from "../../../mobile-web/src/screens/BoardSheet";

const NOW = Date.now();

const BOARD: MobileBoard = {
  on: true,
  available: true,
  tabs: [{ id: "tab-a", label: "Claude" }, { id: "tab-b", label: "Codex" }],
  messages: [
    { id: "m1", kind: "tab", from: "tab-a", to: "tab-b", board: false, atMs: NOW - 5000, replyTo: null, text: "please review src/lib.rs", readBy: [], read: false },
    { id: "m2", kind: "tab", from: "tab-b", to: null, board: true, atMs: NOW - 4000, replyTo: null, text: "gates are running", readBy: ["tab-a"], read: true },
    { id: "m3", kind: "user", from: null, to: "tab-a", board: false, atMs: NOW - 3000, replyTo: "m1", text: "stop editing", readBy: ["tab-a"], read: true },
    { id: "m4", kind: "host", from: null, to: "tab-a", board: false, atMs: NOW - 2000, replyTo: null, text: "", event: { event: "claim_conflict", tab: "tab-b", paths: ["src/a.rs"] }, readBy: [], read: false },
  ],
  claims: [{ tab: "tab-a", paths: ["src/", "docs/x.md"], note: "refactoring", atMs: NOW - 1000 }],
};

function hostAnswering(body: MobileBoard | "old") {
  return vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    expect(String(input)).toBe("/api/v1/projects/p1/board");
    expect(init?.method ?? "GET").toBe("GET");
    if (body === "old") return new Response(null, { status: 404 });
    return new Response(JSON.stringify(body), { status: 200 });
  });
}

describe("Mobile project — Board sheet", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("lists the messages in one timeline with their senders, readers and the claims", async () => {
    const fetchMock = hostAnswering(BOARD);
    vi.stubGlobal("fetch", fetchMock);
    render(<BoardSheet projectId="p1" label="Aurora" onClose={() => {}} />);
    const sheet = await screen.findByRole("dialog", { name: "Board · Aurora" });
    await within(sheet).findByText("Messages (4)");

    const [claims, messages] = within(sheet).getAllByRole("list");
    const claimRow = within(claims).getByRole("listitem");
    expect(claimRow.textContent).toContain("Claude");
    expect(claimRow.textContent).toContain("src/, docs/x.md");
    expect(claimRow.textContent).toContain("refactoring");

    const rows = within(messages).getAllByRole("listitem");
    expect(rows.map((row) => row.querySelector(".board-text")?.textContent)).toEqual([
      "please review src/lib.rs",
      "gates are running",
      "stop editing",
      "Codex claimed src/a.rs, which overlaps a claim of this tab.",
    ]);
    expect(rows[0].textContent).toContain("Claude → Codex");
    expect(rows[0].textContent).toContain("unread");
    expect(rows[1].textContent).toContain("Codex → everyone");
    expect(rows[1].textContent).toContain("read Claude");
    expect(rows[2].textContent).toContain("You → Claude");
    expect(rows[2].className).toBe("current");
    expect(rows[3].textContent).toContain("App");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("says so when the switch is off, the file cannot be read, or the host is older", async () => {
    vi.stubGlobal("fetch", hostAnswering({ on: false, available: true, tabs: [], messages: [], claims: [] }));
    const off = render(<BoardSheet projectId="p1" label="Aurora" onClose={() => {}} />);
    expect(await screen.findByText("Tab messages are switched off on the computer.")).toBeTruthy();
    off.unmount();

    vi.stubGlobal("fetch", hostAnswering({ on: true, available: false, tabs: [], messages: [], claims: [] }));
    const broken = render(<BoardSheet projectId="p1" label="Aurora" onClose={() => {}} />);
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByText("No messages yet.")).toBeNull();
    broken.unmount();

    vi.stubGlobal("fetch", hostAnswering({ on: true, available: true, tabs: [], messages: [], claims: [] }));
    const empty = render(<BoardSheet projectId="p1" label="Aurora" onClose={() => {}} />);
    expect(await screen.findByText("No messages yet.")).toBeTruthy();
    empty.unmount();

    vi.stubGlobal("fetch", hostAnswering("old"));
    render(<BoardSheet projectId="p1" label="Aurora" onClose={() => {}} />);
    expect(await screen.findByText("The phone host is older than this view — update the desktop.")).toBeTruthy();
  });
});
