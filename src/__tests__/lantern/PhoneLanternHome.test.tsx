/**
 * The phone's Home under Lantern (plan C2–C4): the Quay deck in place of
 * Needs you's list, lamps on the moorings, the Tide pill and the bloom — and
 * none of it under Classic, where Home renders exactly as before.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActivityTab } from "../../../mobile-web/src/api";
import { Home } from "../../../mobile-web/src/screens/Home";
import { setLanternCalm, setPhoneUiStyle } from "../../../mobile-web/src/uiStyle";

const fetchMock = vi.fn();

function tab(id: string, status: ActivityTab["agent_status"], extra: Partial<ActivityTab> = {}): ActivityTab {
  return { id, label: id, kind: "agent", agent_label: "Claude", agent_status: status, available: true, viewer_busy: false, project_id: "p1", project_label: "Alpha", ...extra };
}

const held: { tab: string; message: string }[] = [];
function serve(tabs: ActivityTab[]) {
  fetchMock.mockImplementation(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("/api/v1/activity")) return new Response(JSON.stringify({ tabs, desktop_available: true }), { status: 200 });
    if (url.startsWith("/api/v1/alerts")) return new Response(JSON.stringify({ alerts: { enabled: false, items: [] } }), { status: 200 });
    if (url.includes("/held")) {
      held.push({ tab: url, message: String(JSON.parse(String(init?.body ?? "{}")).message ?? "") });
      return new Response(JSON.stringify({ id: "h1" }), { status: 200 });
    }
    return new Response(JSON.stringify({ projects: [{ id: "p1", label: "Alpha", status: "active", live_sessions: 3, agents: { working: 1, question: 2, done: 0 } }] }), { status: 200 });
  });
}

const noop = () => {};
const root = document.documentElement;

beforeEach(() => {
  localStorage.clear();
  held.length = 0;
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  fetchMock.mockReset();
  vi.unstubAllGlobals();
  root.removeAttribute("data-ui");
  root.removeAttribute("data-calm");
});

describe("phone Home in Classic", () => {
  it("draws Needs you's list and no Lantern element at all", async () => {
    serve([tab("ask", "question"), tab("busy", "working")]);
    const view = render(<Home tabby={noop} open={noop} openTab={noop} todo={noop} mail={noop} />);
    await screen.findByText("Alpha · ask");
    expect(screen.getByRole("region", { name: /^Needs you/ })).toBeTruthy();
    expect(view.container.querySelector("[class*='ln-']")).toBeNull();
    expect(screen.queryByRole("region", { name: "Tide" })).toBeNull();
  });
});

describe("phone Home in Lantern", () => {
  beforeEach(() => root.setAttribute("data-ui", "lantern"));

  it("draws the Quay deck with the same rows, and Later sends the front card back", async () => {
    serve([tab("first", "question", { working_at: 2_000 }), tab("second", "question", { working_at: 1_000 })]);
    const opened: string[] = [];
    render(<Home tabby={noop} open={noop} openTab={(_project, row) => opened.push(row.id)} todo={noop} mail={noop} />);
    expect(await screen.findByRole("heading", { name: "Waiting on you" })).toBeTruthy();
    // The list is gone; the glance bar (the door to Agents) stays.
    expect(screen.queryByRole("region", { name: /^Needs you/ })).toBeNull();
    expect(screen.getByRole("navigation", { name: "Agents at a glance" })).toBeTruthy();
    const front = () => screen.getByRole("article", { name: "Card 1 of 2" });
    expect(within(front()).getByText("first")).toBeTruthy();
    fireEvent.click(within(front()).getByRole("button", { name: "Later" }));
    expect(within(front()).getByText("second")).toBeTruthy();
    fireEvent.click(within(front()).getByRole("button", { name: "Answer" }));
    expect(opened).toEqual(["second"]);
    fireEvent.click(screen.getByRole("button", { name: "Show all 2" }));
    expect(screen.getByRole("article", { name: "Card 2 of 2" })).toBeTruthy();
  });

  it("puts a lamp per active tab on its mooring, and a tap blooms it", async () => {
    serve([tab("ask", "question"), tab("busy", "working")]);
    const opened: string[] = [];
    render(<Home tabby={noop} open={noop} openTab={(_project, row) => opened.push(row.id)} todo={noop} mail={noop} />);
    const mooring = await screen.findByRole("group", { name: "Agents of Alpha" });
    const lamps = within(mooring).getAllByRole("button");
    // Asking leads.
    expect(lamps.map((lamp) => lamp.getAttribute("aria-label"))).toEqual(["Claude, ask, asking", "Claude, busy, working"]);
    fireEvent.click(lamps[0]);
    const bloom = screen.getByRole("dialog", { name: "What to do with Claude, ask, asking" });
    expect(within(bloom).getAllByRole("button").map((petal) => petal.textContent)).toEqual(["Answer", "Open"]);
    fireEvent.click(within(bloom).getByRole("button", { name: "Answer" }));
    expect(opened).toEqual(["ask"]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("blooms a cut-off tab with Continue, which holds \"continue\" for it", async () => {
    serve([tab("cut", "interrupted")]);
    render(<Home tabby={noop} open={noop} openTab={noop} todo={noop} mail={noop} />);
    const mooring = await screen.findByRole("group", { name: "Agents of Alpha" });
    fireEvent.click(within(mooring).getByRole("button"));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(held.map((entry) => entry.message)).toEqual(["continue"]));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("lists the same petals as a plain sheet under Calm motion", async () => {
    // The phone's own switch, as its sheet sets it (Lantern by the phone's choice).
    setPhoneUiStyle("lantern");
    setLanternCalm(true);
    expect(root.getAttribute("data-calm")).toBe("on");
    serve([tab("ask", "question")]);
    render(<Home tabby={noop} open={noop} openTab={noop} todo={noop} mail={noop} />);
    const mooring = await screen.findByRole("group", { name: "Agents of Alpha" });
    fireEvent.click(within(mooring).getByRole("button"));
    expect(document.querySelector(".ln-bloom")).toBeNull();
    const sheet = screen.getByRole("dialog");
    expect(within(sheet).getByText("Answer")).toBeTruthy();
    expect(within(sheet).getByText("Open")).toBeTruthy();
  });

  it("opens the Tide pill into a stepped scrub that jumps to a turn", async () => {
    serve([tab("done", "done", { done_at: Date.now() - 3_600_000 })]);
    const opened: string[] = [];
    render(<Home tabby={noop} open={noop} openTab={(_project, row) => opened.push(row.id)} todo={noop} mail={noop} />);
    const tide = await screen.findByRole("region", { name: "Tide" });
    await waitFor(() => expect(within(tide).getByText("Nothing else on the tide")).toBeTruthy());
    fireEvent.click(within(tide).getByRole("button", { name: /^Now/ }));
    const slider = within(tide).getByRole("slider", { name: "Move along the tide" });
    expect(within(tide).getByRole("button", { name: "Go there" })).toHaveProperty("disabled", true);
    fireEvent.change(slider, { target: { value: "0" } });
    expect(slider.getAttribute("aria-valuetext")).toMatch(/Agent turn · Alpha · done$/);
    fireEvent.click(within(tide).getByRole("button", { name: "Go there" }));
    expect(opened).toEqual(["done"]);
    fireEvent.click(within(tide).getByRole("button", { name: "Back to now" }));
    expect(slider.getAttribute("aria-valuetext")).toMatch(/^Now /);
  });

  it("goes back to Classic the moment the root does", async () => {
    serve([tab("ask", "question")]);
    const view = render(<Home tabby={noop} open={noop} openTab={noop} todo={noop} mail={noop} />);
    await screen.findByRole("heading", { name: "Waiting on you" });
    root.removeAttribute("data-ui");
    await screen.findByText("Alpha · ask");
    expect(view.container.querySelector("[class*='ln-']")).toBeNull();
  });
});
