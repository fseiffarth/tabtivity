/**
 * The Beam (plan B5): the one command palette, under Lantern with its look,
 * scope chips and the `>` / `?` scopes; under Classic exactly as it was.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const { invokeMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(async (cmd: string) =>
    cmd === "list_project_paths" ? [{ path: "src/main.rs", is_dir: false }] : null,
  ),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}), emit: vi.fn() }));
vi.mock("../../lib/shortcuts/tabJump", () => ({ jumpToTab: vi.fn() }));
vi.mock("../../components/lantern/beamAsk", () => ({ askAssistant: vi.fn(), assistantChat: () => null }));

import { CommandPalette, OPEN_PALETTE_EVENT } from "../../components/layout/CommandPalette";
import { askAssistant } from "../../components/lantern/beamAsk";
import { useBoxesStore } from "../../stores/boxes";
import { resetBoxSlice } from "../../stores/boxSlice";
import { useProjectsStore } from "../../stores/projects";
import { useSettingsStore } from "../../stores/settings";
import { useTabsStore } from "../../stores/tabs";
import type { TabEntry } from "../../stores/tabs/types";
import type { Settings } from "../../types";

const agent: TabEntry = { key: "t1", label: "ch4 figures", cmd: "claude", cwd: "/p", kind: "agent", scope: "p1" };

const openPalette = () =>
  act(async () => {
    window.dispatchEvent(new CustomEvent(OPEN_PALETTE_EVENT));
  });
const groups = () => [...document.querySelectorAll(".command-palette-group")].map((el) => el.textContent);
const type = (value: string) => fireEvent.change(screen.getByRole("textbox"), { target: { value } });
const chips = () => [...document.querySelectorAll<HTMLButtonElement>(".ln-beam-chip")];

function setStyle(style: "classic" | "lantern", assistant = true) {
  useSettingsStore.setState({
    settings: { ui_style: style, assistant } as unknown as Settings,
    loaded: true,
  });
}

beforeEach(() => {
  resetBoxSlice();
  useBoxesStore.setState({ boxes: [], loaded: true });
  useProjectsStore.setState({ projects: [{ id: "p1", name: "Alpha", directory: "/p" } as never], activeId: "p1", loaded: true });
  useTabsStore.setState({ scope: "p1", tabs: [agent], tabsByScope: { p1: [agent] } });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  useSettingsStore.setState({ settings: null, loaded: false });
});

describe("Classic", () => {
  it("keeps its look, its two prefixes and its status marks", async () => {
    setStyle("classic");
    render(<CommandPalette />);
    await openPalette();
    expect(document.querySelector(".command-palette")?.className).toBe("project-dialog dialog-framed command-palette");
    expect(chips()).toHaveLength(0);
    expect(document.querySelector(".ln-lamp")).toBeNull();
    type(">ch4");
    // ">" is no scope in Classic: the text is searched as it stands.
    expect(groups()).not.toEqual(["Actions"]);
  });
});

describe("the Beam", () => {
  it("wears the Lantern look, the scope chips and lamps on tab rows", async () => {
    setStyle("lantern");
    render(<CommandPalette />);
    await openPalette();
    expect(document.querySelector(".command-palette")?.classList.contains("ln-beam")).toBe(true);
    expect(chips().map((chip) => chip.textContent)).toEqual(["All", "#Files", "@Tabs", ">Actions", "?Ask Tabby"]);
    expect(chips()[0].getAttribute("aria-checked")).toBe("true");
    expect(document.querySelector(".command-palette-row .ln-lamp")?.getAttribute("data-kind")).toBe("idle");
  });

  it("narrows to actions and settings under >", async () => {
    setStyle("lantern");
    render(<CommandPalette />);
    await openPalette();
    fireEvent.click(chips()[3]);
    expect((screen.getByRole("textbox") as HTMLInputElement).value).toBe(">");
    expect(groups()).toEqual(["Actions"]);
    type(">theme");
    expect(groups()).toContain("Settings");
    expect(groups()).not.toContain("Tabs");
  });

  it("asks the assistant under ?", async () => {
    setStyle("lantern");
    render(<CommandPalette />);
    await openPalette();
    type("?how do I sync");
    const row = document.querySelector(".command-palette-row")!;
    expect(row.textContent).toContain("Ask Tabby: how do I sync");
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
    expect(askAssistant).toHaveBeenCalledWith("how do I sync");
  });

  it("offers no ? scope with the assistant off", async () => {
    setStyle("lantern", false);
    render(<CommandPalette />);
    await openPalette();
    expect(chips().map((chip) => chip.textContent)).toEqual(["All", "#Files", "@Tabs", ">Actions"]);
    type("?x");
    expect(document.querySelector(".command-palette-row")?.textContent ?? "").not.toContain("Ask");
  });
});
