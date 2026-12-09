/**
 * Steering's jumps that land outside the selected box slice (the project jump,
 * a status jump, Back) leave the box instead of showing the project as a guest
 * pill inside it (`leaveSliceOnLanding`).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue(null) }));

import { leaveSliceOnLanding } from "../../stores/keyboardSteering";
import { useBoxesStore } from "../../stores/boxes";
import { resetBoxSlice, useBoxSliceStore } from "../../stores/boxSlice";
import { useProjectsStore } from "../../stores/projects";
import { useTabsStore } from "../../stores/tabs";
import type { ProjectEntry } from "../../types";

const project = (id: string, position: number) => ({ id, name: id, status: "active", position }) as unknown as ProjectEntry;

describe("leaveSliceOnLanding", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetBoxSlice();
    useProjectsStore.setState({ projects: [project("m1", 1), project("m2", 2), project("out", 3)] });
    useBoxesStore.setState({ boxes: [{ id: "bx", name: "bx", member_ids: ["m1", "m2"], position: 1 }] });
    useBoxSliceStore.getState().setSlice("bx");
    useTabsStore.setState({ scope: "m1" });
  });
  afterEach(() => {
    // Drop any wait a test left behind.
    leaveSliceOnLanding("m1");
    vi.useRealTimers();
  });

  it("clears the slice when the jump lands on a project outside the box", () => {
    leaveSliceOnLanding("out");
    expect(useBoxSliceStore.getState().sliceBoxId).toBe("bx");
    useTabsStore.setState({ scope: "out" });
    expect(useBoxSliceStore.getState().sliceBoxId).toBeNull();
  });

  it("keeps the slice for a member of the box", () => {
    leaveSliceOnLanding("m2");
    useTabsStore.setState({ scope: "m2" });
    expect(useBoxSliceStore.getState().sliceBoxId).toBe("bx");
  });

  it("keeps the slice for scopes that are no project (root, a box's own tab)", () => {
    leaveSliceOnLanding("root");
    leaveSliceOnLanding("box:other");
    useTabsStore.setState({ scope: "root" });
    expect(useBoxSliceStore.getState().sliceBoxId).toBe("bx");
  });

  it("drops the wait when the switch went elsewhere, or another box was picked", () => {
    leaveSliceOnLanding("out");
    useTabsStore.setState({ scope: "m2" });
    useTabsStore.setState({ scope: "out" });
    expect(useBoxSliceStore.getState().sliceBoxId).toBe("bx");

    useBoxesStore.setState({
      boxes: [...useBoxesStore.getState().boxes, { id: "by", name: "by", member_ids: [], position: 2 }],
    });
    useTabsStore.setState({ scope: "m1" });
    leaveSliceOnLanding("out");
    useBoxSliceStore.getState().setSlice("by");
    useTabsStore.setState({ scope: "out" });
    expect(useBoxSliceStore.getState().sliceBoxId).toBe("by");
  });

  it("clears at once when the project is already on screen", () => {
    useTabsStore.setState({ scope: "out" });
    leaveSliceOnLanding("out");
    expect(useBoxSliceStore.getState().sliceBoxId).toBeNull();
  });
});
