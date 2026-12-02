/**
 * A box on the phone names the member a tab runs in and starts new tabs in one
 * (mobile box parity plan, step 5): the member's name beside a tab's title (the
 * model tag's treatment), a "Start in" picker in the ＋ sheet fed by the box's
 * detail (`places`, opaque ids), the pick riding as `place`, the ＋ remembering
 * it per box on this phone.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Project } from "../../../mobile-web/src/screens/Project";
import { NewTabSheet } from "../../../mobile-web/src/screens/NewTabSheet";
import type { AgentRow, PlaceRow } from "../../../mobile-web/src/api";
import { forgetDeviceData } from "../../../mobile-web/src/forgetDeviceData";
import { readNewTabPlace, rememberedPlace, writeNewTabPlace } from "../../../mobile-web/src/newTabDefault";
import { storageKey } from "../../lib/brand";

const fetchMock = vi.fn();
const NEW_TAB = { id: "t-new", label: "claude 2", kind: "agent", available: true, viewer_busy: false };
const PLACES: PlaceRow[] = [{ id: "pl-lib", name: "Lib" }, { id: "pl-copy", name: "Mirror", copy: true }];

const BOX = {
  project: { id: "bx", label: "Paper", status: "active", kind: "box", live_sessions: 2, places: PLACES, places_hidden: 2 },
  desktop_available: true,
  tabs: [
    { id: "a", label: "Claude — Lib", kind: "agent", agent_label: "Claude", available: true, viewer_busy: false, member: "Lib" },
    { id: "b", label: "Box shell", kind: "shell", available: true, viewer_busy: false },
  ],
  agents: [{ id: "claude", label: "Claude", modes: ["plan"], default: true }],
  shells: true,
  create: "all",
};

function serve(detail: Record<string, unknown>) {
  fetchMock.mockImplementation((url: string, init?: RequestInit) => Promise.resolve(
    init?.method === "POST"
      ? new Response(JSON.stringify({ tab: NEW_TAB }), { status: 200 })
      : new Response(JSON.stringify(String(url).includes("launch-options")
        ? { worktrees: [{ id: "w0", label: "", main: true }, { id: "w1", label: "fix", branch: "fix-build", main: false }], cloud: [{ agent_id: "claude", action: "new", task: false }], sign_in: [{ agent_id: "claude", signed_in: false }] }
        : detail), { status: 200 }),
  ));
}

const posted = () => fetchMock.mock.calls
  .filter(([, init]) => (init as RequestInit | undefined)?.method === "POST")
  .map(([, init]) => JSON.parse(String((init as RequestInit).body)) as Record<string, unknown>);

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  fetchMock.mockReset();
  vi.unstubAllGlobals();
});

const openSheet = async () => {
  render(<Project id="bx" back={() => {}} terminal={() => {}} />);
  await screen.findByText("Claude — Lib");
  fireEvent.contextMenu(screen.getByRole("button", { name: /^New .* tab|^New tab/ }));
  return screen.findByRole("dialog", { name: "New tab" });
};

describe("Mobile box — the member a tab runs in", () => {
  it("names the member beside the title of a tab in one, and nothing on a box-folder tab", async () => {
    serve(BOX);
    render(<Project id="bx" back={() => {}} terminal={() => {}} />);
    await screen.findByText("Claude — Lib");
    const chip = screen.getByTitle("Runs in Lib");
    expect(chip.className).toContain("tab-card-model");
    expect(chip.textContent).toBe("Lib");
    expect(document.querySelectorAll(".tab-card-model")).toHaveLength(1);
  });
});

describe("Mobile box — Start in", () => {
  it("offers Whole box first, each member (a copy marked), and counts what is left to the desktop", async () => {
    serve(BOX);
    const sheet = await openSheet();
    const field = within(sheet).getByRole("button", { name: /^Start in/ });
    expect(field.textContent).toContain("Whole box");
    fireEvent.click(field);
    const list = within(sheet).getByRole("list", { name: /^Start in/ });
    expect([...list.querySelectorAll("li")].map((row) => row.textContent?.replace(/\s+/g, " ").trim())).toEqual([
      expect.stringContaining("Whole box"),
      expect.stringContaining("Lib"),
      expect.stringMatching(/Mirror.*Local copy of a remote project/),
    ]);
    expect(within(sheet).getByText("2 more members cannot be picked here.")).toBeTruthy();
  });

  it("says it in the singular for one", async () => {
    serve({ ...BOX, project: { ...BOX.project, places_hidden: 1 } });
    const sheet = await openSheet();
    expect(within(sheet).getByText("1 more member cannot be picked here.")).toBeTruthy();
  });

  it("shows no picker for a box with no place, and none for a project", async () => {
    serve({ ...BOX, project: { ...BOX.project, places: undefined, places_hidden: undefined } });
    const sheet = await openSheet();
    expect(within(sheet).queryByRole("button", { name: /^Start in/ })).toBeNull();
    expect(within(sheet).queryByText(/cannot be picked here/)).toBeNull();
  });

  it("sends the pick as `place` with a key of its own, for the shell and the agent", async () => {
    serve(BOX);
    const sheet = await openSheet();
    fireEvent.click(within(sheet).getByRole("button", { name: /^Start in/ }));
    fireEvent.click(within(within(sheet).getByRole("list", { name: /^Start in/ })).getByText("Lib"));
    fireEvent.click(within(sheet).getByRole("button", { name: "New shell" }));
    await waitFor(() => expect(posted()).toHaveLength(1));
    expect(posted()[0]).toMatchObject({ kind: "shell", place: "pl-lib" });
    // The whole box again: no place, and a different key (the action names it).
    fireEvent.contextMenu(screen.getByRole("button", { name: /^New .* tab|^New tab/ }));
    const second = await screen.findByRole("dialog", { name: "New tab" });
    // The pick was remembered: the sheet opens on it.
    expect(within(second).getByRole("button", { name: /^Start in/ }).textContent).toContain("Lib");
    fireEvent.click(within(second).getByRole("button", { name: /^Start in/ }));
    fireEvent.click(within(within(second).getByRole("list", { name: /^Start in/ })).getByText("Whole box"));
    fireEvent.click(within(second).getByRole("button", { name: "New shell" }));
    await waitFor(() => expect(posted()).toHaveLength(2));
    expect(posted()[1].place).toBeUndefined();
    expect(posted()[0].idempotency_key).not.toBe(posted()[1].idempotency_key);
  });

  it("offers no worktree, cloud or sign-in with a place, and the API and local rows carry it", async () => {
    const agents: AgentRow[] = [{ id: "claude", label: "Claude", modes: [] }];
    fetchMock.mockImplementation(() => Promise.resolve(new Response(JSON.stringify({
      worktrees: [{ id: "w0", label: "", main: true }, { id: "w1", label: "fix", branch: "fix-build", main: false }],
      cloud: [{ agent_id: "claude", action: "new", task: false }],
      sign_in: [{ agent_id: "claude", signed_in: false }],
      api_key: [{ agent_id: "claude" }], // privacy-check: ok — the create options' field name, no secret
      local: { model: "qwen3:8b", ready: true, agents: [{ id: "L1", label: "Pi", caution: false }] },
    }), { status: 200 })));
    const onPick = vi.fn();
    render(<NewTabSheet projectId="bx" agents={agents} shells busy={false} places={PLACES} onPick={onPick} onSendFile={() => undefined} onClose={() => undefined} />);
    // Whole box: the worktree row, the cloud group and sign-in are there.
    expect(await screen.findByRole("button", { name: /^Agents start in/ })).toBeTruthy();
    expect(screen.getByText(/Sign in to an agent/i)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Start in/ }));
    fireEvent.click(within(screen.getByRole("list", { name: /^Start in/ })).getByText("Lib"));
    expect(screen.queryByRole("button", { name: /^Agents start in/ })).toBeNull();
    expect(screen.queryByText(/Sign in to an agent/i)).toBeNull();
    expect(document.querySelector(".new-tab-cloud")).toBeNull();
    fireEvent.click(screen.getByText("Claude (API)"));
    expect(onPick).toHaveBeenLastCalledWith("agent", agents[0], undefined, { place: "pl-lib", api_key: true });
    fireEvent.click(screen.getByText("Pi"));
    expect(onPick).toHaveBeenLastCalledWith("agent", undefined, undefined, { local: "L1", place: "pl-lib" });
    fireEvent.click(screen.getByRole("button", { name: "Claude" }));
    expect(onPick).toHaveBeenLastCalledWith("agent", agents[0], undefined, { place: "pl-lib" });
  });
});

describe("Mobile box — ＋ remembers the place", () => {
  it("starts the default agent in the last place and says so, only while the box still lists it", async () => {
    writeNewTabPlace("bx", "pl-copy");
    serve(BOX);
    render(<Project id="bx" back={() => {}} terminal={() => {}} />);
    await screen.findByText("Claude — Lib");
    const fab = screen.getByRole("button", { name: "New tab" });
    expect(fab.getAttribute("title")).toBe("New Claude tab in Mirror · hold for every choice");
    fireEvent.click(fab);
    await waitFor(() => expect(posted()).toHaveLength(1));
    expect(posted()[0]).toMatchObject({ kind: "agent", agent_id: "claude", place: "pl-copy" });
    cleanup();
    fetchMock.mockReset();
    serve({ ...BOX, project: { ...BOX.project, places: [PLACES[0]] } });
    render(<Project id="bx" back={() => {}} terminal={() => {}} />);
    await screen.findByText("Claude — Lib");
    expect(screen.getByRole("button", { name: "New tab" }).getAttribute("title")).toBe("New Claude tab · hold for every choice");
  });

  it("keeps the pick per box, falls back to the whole box for a place that is gone, and is forgotten with the device", async () => {
    writeNewTabPlace("bx", "pl-lib");
    writeNewTabPlace("other", "pl-x");
    expect(readNewTabPlace("bx")).toBe("pl-lib");
    expect(rememberedPlace("bx", PLACES)).toBe("pl-lib");
    expect(rememberedPlace("bx", [PLACES[1]])).toBe("");
    expect(rememberedPlace("bx", undefined)).toBe("");
    writeNewTabPlace("bx", "");
    expect(readNewTabPlace("bx")).toBe("");
    expect(readNewTabPlace("other")).toBe("pl-x");
    await forgetDeviceData();
    expect(readNewTabPlace("other")).toBe("");
    expect(localStorage.getItem(storageKey("mobile.newTabPlace"))).toBeNull();
  });

  it("a tap on a project's ＋ sends no place", async () => {
    serve({ ...BOX, project: { id: "p", label: "Alpha", status: "active", live_sessions: 1 } });
    render(<Project id="p" back={() => {}} terminal={() => {}} />);
    await screen.findByText("Claude — Lib");
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    await waitFor(() => expect(posted()).toHaveLength(1));
    expect(posted()[0].place).toBeUndefined();
  });
});
