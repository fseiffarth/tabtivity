/**
 * The phone's project wheel: the two-finger turn read apart from a scroll and a
 * pinch, the ring's order, and the wheel itself — it stays open when the
 * fingers lift, goes on a tap, and lands on the tab last open in a project.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProjectWheel, type ProjectWheelHandle } from "../../../mobile-web/src/components/ProjectWheel";
import { resetBackStackForTests } from "../../../mobile-web/src/backStack";
import type { ProjectRow } from "../../../mobile-web/src/api";
import { noteProjectVisit, parseRecent, RECENT_CAP, withVisit } from "../../../mobile-web/src/wheel/recentProjects";
import { CIRCLE_OPEN, trackTurn, type Point } from "../../../mobile-web/src/wheel/turnGesture";
import { forgetWheelData } from "../../../mobile-web/src/wheel/wheelCache";
import { wheelInitials, wheelOrder, wheelState, WHEEL_PLACES } from "../../../mobile-web/src/wheel/wheelRows";

type Pair = [Point, Point];
const RAD = Math.PI / 180;
/** Two fingers side by side, drawing `degrees` of a circle. */
const circle = (degrees: number, radius = 45) => (t: number): Pair => {
  const x = 200 + radius * Math.cos(degrees * t * RAD);
  const y = 600 + radius * Math.sin(degrees * t * RAD);
  return [{ x: x - 35, y }, { x: x + 35, y: y + 8 }];
};
const twist = (degrees: number) => (t: number): Pair => {
  const x = 50 * Math.cos(degrees * t * RAD);
  const y = 50 * Math.sin(degrees * t * RAD);
  return [{ x: 200 - x, y: 600 - y }, { x: 200 + x, y: 600 + y }];
};
function turn(path: (t: number) => Pair, open = false, moves = 120) {
  const track = trackTurn(...path(0), open);
  let opened = 0;
  let last = { mode: null as string | null, opened: false, steps: 0 };
  for (let index = 1; index <= moves; index += 1) {
    last = track(...path(index / moves));
    if (last.opened) opened += 1;
  }
  return { mode: last.mode, steps: last.steps, opened };
}

describe("the two-finger turn", () => {
  it("opens on a circle and steps on with it, either way round", () => {
    expect(turn(circle(CIRCLE_OPEN - 25))).toEqual({ mode: null, steps: 0, opened: 0 });
    expect(turn(circle(250))).toEqual({ mode: "circle", steps: 3, opened: 1 });
    expect(turn(circle(-250))).toEqual({ mode: "circle", steps: -3, opened: 1 });
    expect(turn(circle(250, 90)).steps).toBe(3);
  });

  it("opens on a twist with the hand still", () => {
    expect(turn(twist(20)).mode).toBeNull();
    expect(turn(twist(62))).toEqual({ mode: "twist", steps: 1, opened: 1 });
    expect(turn(twist(-62)).steps).toBe(-1);
  });

  it("reads no turn from a pinch, a scroll or a scroll that turns back", () => {
    expect(turn((t) => [{ x: 170 - 90 * t, y: 600 - 20 * t }, { x: 230 + 90 * t, y: 600 + 25 * t }]).mode).toBeNull();
    expect(turn((t) => [{ x: 160 + 25 * Math.sin(2 * t), y: 650 - 300 * t }, { x: 230 + 25 * Math.sin(2 * t), y: 650 - 300 * t }]).mode).toBeNull();
    expect(turn((t) => {
      const y = 650 - 200 * Math.sin(t * Math.PI);
      return [{ x: 160 + 3 * Math.sin(9 * t), y }, { x: 230 + 3 * Math.sin(9 * t), y }];
    }).mode).toBeNull();
  });

  it("goes on from an open wheel at the first step, without opening it again", () => {
    expect(turn(circle(95), true)).toEqual({ mode: "circle", steps: 2, opened: 0 });
    expect(turn(twist(27), true)).toEqual({ mode: "twist", steps: 1, opened: 0 });
  });
});

const row = (id: string, label: string, more: Partial<ProjectRow> = {}): ProjectRow => ({ id, label, status: "active", live_sessions: 1, ...more });
const NONE = { favorites: [], hidden: [], groups: [], member: {}, folded: [] };

describe("what is on the ring", () => {
  it("puts here first, then the last visited, then Home's order without its hidden ones", () => {
    const rows = [row("a", "A"), row("b", "B"), row("c", "C"), row("d", "D"), row("t", "Tabby", { kind: "assistant" }), row("r", "root", { kind: "root" })];
    expect(wheelOrder({ rows, tabs: [] }, "c", [{ id: "c" }, { id: "a" }, { id: "gone" }], ["d"], { ...NONE, hidden: ["b"] })).toEqual(["c", "a", "d"]);
    // The root console is on it once it was visited; Tabby only from inside it.
    expect(wheelOrder({ rows, tabs: [] }, "t", [{ id: "r" }, { id: "t" }], [], NONE)).toEqual(["t", "r", "a", "b", "c", "d"]);
    const many = Array.from({ length: 20 }, (_, index) => row(`p${index}`, `P${index}`));
    expect(wheelOrder({ rows: many, tabs: [] }, "p5", [], [], NONE)).toHaveLength(WHEEL_PLACES);
  });

  it("names the most pressing state and two letters", () => {
    const tab = { id: "x", label: "X", kind: "agent", available: true, viewer_busy: false, project_id: "a", project_label: "A" } as const;
    expect(wheelState(row("a", "A"), [{ ...tab, agent_status: "working" }, { ...tab, id: "y", agent_status: "question" }])).toBe("question");
    expect(wheelState(row("a", "A", { agents: { working: 0, question: 0, done: 2 } }), [])).toBe("done");
    expect(wheelState(row("b", "B"), [{ ...tab, agent_status: "working" }])).toBe("idle");
    expect([wheelInitials(row("a", "harbor map")), wheelInitials(row("a", "notes")), wheelInitials(row("a", "x")), wheelInitials(row("a", "T", { kind: "box" }))]).toEqual(["HM", "No", "X", "⬡"]);
  });

  it("keeps the tab a project was left at, and only ids", () => {
    expect(withVisit([{ id: "a", tab: "1" }, { id: "b" }], "b", "2")).toEqual([{ id: "b", tab: "2" }, { id: "a", tab: "1" }]);
    expect(withVisit([{ id: "b" }, { id: "a", tab: "1" }], "a")).toEqual([{ id: "a", tab: "1" }, { id: "b" }]);
    expect(withVisit(Array.from({ length: RECENT_CAP }, (_, index) => ({ id: `p${index}` })), "new")).toHaveLength(RECENT_CAP);
    expect(parseRecent([{ id: "a", tab: 4 }, { id: "" }, null, { id: "b", tab: "1", label: "secret" }])).toEqual([{ id: "a" }, { id: "b", tab: "1" }]);
    expect(parseRecent({ id: "a" })).toEqual([]);
  });
});

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
const TAB = { id: "t2", label: "Frost dates", kind: "agent", available: true, viewer_busy: false };

function touch(type: string, at: Element, points: Pair | [Point]) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "touches", { value: points.map((point, identifier) => ({ identifier, target: at, clientX: point.x, clientY: point.y })) });
  act(() => { at.dispatchEvent(event); });
  return event;
}
/** Draws a turn and lifts one finger. */
function draw(at: Element, path: (t: number) => Pair) {
  touch("touchstart", at, path(0));
  for (let index = 1; index <= 60; index += 1) touch("touchmove", at, path(index / 60));
  touch("touchend", at, [path(1)[0]]);
}

describe("the wheel", () => {
  const onGo = vi.fn();
  const onAll = vi.fn();
  const handle: { current: ProjectWheelHandle | null } = { current: null };
  let tabAnswer: () => Response;
  const mount = async (inTab = true) => {
    render(<>
      <main className="terminal-screen"><p data-testid="chat">words</p><textarea aria-label="composer" /></main>
      <ProjectWheel handle={handle} project="a" inTab={inTab} onGo={onGo} onAll={onAll} />
    </>);
    await act(async () => {});
  };
  const chosen = () => document.querySelector(".project-wheel-hub strong")?.textContent;

  beforeEach(() => {
    localStorage.clear();
    forgetWheelData();
    resetBackStackForTests();
    onGo.mockReset();
    onAll.mockReset();
    tabAnswer = () => json({ tab: TAB });
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.startsWith("/api/v1/projects")) return json({ projects: [row("a", "Harbor map"), row("b", "Garden planner"), row("c", "Thesis")] });
      if (url.startsWith("/api/v1/activity")) return json({ tabs: [{ ...TAB, project_id: "b", project_label: "Garden planner", agent_status: "question" }], desktop_available: true });
      return tabAnswer();
    }));
    noteProjectVisit("b", "t2");
    noteProjectVisit("a", "t1");
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("stays open when the fingers lift, and a second turn goes on from there", async () => {
    await mount();
    draw(screen.getByTestId("chat"), circle(175));
    expect(screen.getByRole("dialog", { name: "Switch project" })).toBeTruthy();
    expect(chosen()).toBe("Garden planner");
    expect(document.querySelector(".project-wheel-hub")?.textContent).toContain("Frost dates");
    expect(onGo).not.toHaveBeenCalled();
    draw(document.querySelector(".project-wheel")!, circle(75));
    expect(chosen()).toBe("Thesis");
    draw(document.querySelector(".project-wheel")!, circle(-95));
    expect(chosen()).toBe("Harbor map");
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("keeps the browser's pinch and scroll off it only while two fingers are down", async () => {
    await mount();
    const chat = screen.getByTestId("chat");
    expect(touch("touchstart", chat, [{ x: 1, y: 1 }]).defaultPrevented).toBe(false);
    expect(touch("touchmove", chat, [{ x: 9, y: 9 }]).defaultPrevented).toBe(false);
    expect(touch("touchstart", chat, circle(10)(0)).defaultPrevented).toBe(true);
    touch("touchend", chat, [{ x: 1, y: 1 }]);
    // A text field keeps its two-finger caret.
    expect(touch("touchstart", screen.getByLabelText("composer"), circle(10)(0)).defaultPrevented).toBe(false);
  });

  it("still reads the turn when a redraw takes the element under the fingers away", async () => {
    await mount();
    const chat = screen.getByTestId("chat");
    const inner = chat.appendChild(document.createElement("b"));
    touch("touchstart", inner, circle(175)(0));
    inner.remove();
    for (let index = 1; index <= 60; index += 1) touch("touchmove", inner, circle(175)(index / 60));
    touch("touchend", inner, [{ x: 1, y: 1 }]);
    expect(chosen()).toBe("Garden planner");
  });

  it("lands on the tab last open in the project tapped, from a tab", async () => {
    await mount();
    act(() => handle.current?.open());
    fireEvent.click(screen.getByRole("button", { name: "Garden planner, question" }));
    await waitFor(() => expect(onGo).toHaveBeenCalledWith({ section: "projects", projectId: "b", tab: TAB }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("lands on the project's screen when that tab is gone, or from a project's screen", async () => {
    tabAnswer = () => new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
    await mount();
    act(() => handle.current?.open());
    fireEvent.click(screen.getByRole("button", { name: "Garden planner, question" }));
    await waitFor(() => expect(onGo).toHaveBeenCalledWith({ section: "projects", projectId: "b" }));
    cleanup();
    onGo.mockReset();
    tabAnswer = () => json({ tab: TAB });
    await mount(false);
    act(() => handle.current?.open());
    fireEvent.click(screen.getByRole("button", { name: "Garden planner, question" }));
    expect(onGo).toHaveBeenCalledWith({ section: "projects", projectId: "b" });
  });

  it("goes nowhere after Close, though a tab was still being looked up", async () => {
    let answer: (response: Response) => void = () => {};
    await mount();
    const held = new Promise<Response>((resolve) => { answer = resolve; });
    const listed = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation((input, init) => String(input).startsWith("/api/v1/tabs/") ? held : listed(input, init));
    act(() => handle.current?.open());
    fireEvent.click(screen.getByRole("button", { name: "Garden planner, question" }));
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(async () => { answer(json({ tab: TAB })); await held; });
    expect(onGo).not.toHaveBeenCalled();
  });

  it("closes with Escape, the middle while here is chosen, and a tap beside it; All projects asks for the search", async () => {
    await mount();
    const open = () => act(() => handle.current?.open());
    open();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    open();
    fireEvent.click(document.querySelector(".project-wheel-hub")!);
    expect(screen.queryByRole("dialog")).toBeNull();
    open();
    fireEvent.click(screen.getByRole("dialog"));
    expect(screen.queryByRole("dialog")).toBeNull();
    open();
    fireEvent.click(screen.getByRole("button", { name: "All projects" }));
    expect(onAll).toHaveBeenCalledOnce();
    expect(onGo).not.toHaveBeenCalled();
  });
});
