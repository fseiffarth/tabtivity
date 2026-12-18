/**
 * Project tags: the shared rules (`shared/projectTags`), the strip's tag filter
 * (`boxSlice` `stripProjects` + `sliceTag`, and the station ring that walks the
 * same list), the search's tag rows and `#` queries (`projectSearchRows`), and
 * renaming/merging/deleting a tag across projects (`renameTag`).
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import type { ProjectBox, ProjectEntry } from "../../types";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));

import {
  cleanTags,
  hasTag,
  parseTagQuery,
  renameTagIn,
  tagColor,
  tagCounts,
} from "../../../shared/projectTags";
import { resetBoxSlice, stripProjects, useBoxSliceStore } from "../../stores/boxSlice";
import { useBoxesStore } from "../../stores/boxes";
import { useProjectsStore } from "../../stores/projects";
import { useTabsStore } from "../../stores/tabs";
import { projectStations } from "../../stores/keyboardSteering";
import { projectSearchRows, searchRowId, searchRowName } from "../../lib/projects/projectSearchRows";

const proj = (
  id: string,
  categories: string[] = [],
  status: "active" | "inactive" | "current" = "active",
  position = 10,
): ProjectEntry => ({
  id,
  name: id,
  status,
  position,
  local_file: `/p/${id}/project.json`,
  ...(categories.length ? { categories } : {}),
});
const box = (id: string, member_ids: string[]): ProjectBox => ({ id, name: id, member_ids, position: 1, folder: `/boxes/${id}` });

beforeEach(() => {
  invoke.mockReset();
  invoke.mockResolvedValue(undefined);
  resetBoxSlice();
  useBoxesStore.setState({ boxes: [] });
  useTabsStore.setState({ scope: "root" });
});

describe("shared tag rules", () => {
  it("cleans, compares and colours tags case- and spacing-insensitively", () => {
    expect(cleanTags(["Work", " work ", "client   x", ""])).toEqual(["Work", "client x"]);
    expect(hasTag(["Client X"], "client  x")).toBe(true);
    expect(hasTag(["work"], "")).toBe(false);
    expect(tagColor("Work")).toBe(tagColor(" work"));
  });

  it("counts tags across lists, most used first", () => {
    expect(tagCounts([["a", "b"], ["B"], ["c", "b"]])).toEqual([
      { tag: "b", count: 3 },
      { tag: "a", count: 1 },
      { tag: "c", count: 1 },
    ]);
  });

  it("renames, merges and deletes a tag in a list, and says when the list does not hold it", () => {
    expect(renameTagIn(["a", "b"], "A", "z")).toEqual(["z", "b"]);
    expect(renameTagIn(["a", "b"], "a", "B")).toEqual(["B"]);
    expect(renameTagIn(["b", "a"], "a", "B")).toEqual(["B"]);
    expect(renameTagIn(["a", "b"], "a", "  ")).toEqual(["b"]);
    expect(renameTagIn(["a"], "x", "y")).toBeNull();
  });

  it("reads a leading # as a tags-only query", () => {
    expect(parseTagQuery("  #Paper ")).toEqual({ text: "paper", tagOnly: true });
    expect(parseTagQuery("Paper")).toEqual({ text: "paper", tagOnly: false });
    expect(parseTagQuery("#")).toEqual({ text: "", tagOnly: true });
  });
});

describe("the strip's tag filter", () => {
  const projects = [
    proj("a", ["paper"], "active", 1),
    proj("b", [], "current", 2),
    proj("c", ["Paper"], "inactive", 3),
    proj("d", ["other"], "active", 4),
  ];

  it("shows the tagged projects, closed ones too, plus the project in scope last", () => {
    expect(stripProjects(projects, null, "b", "paper").map((p) => p.id)).toEqual(["a", "c", "b"]);
    expect(stripProjects(projects, null, "a", "paper").map((p) => p.id)).toEqual(["a", "c"]);
    expect(stripProjects(projects, null, "root", "paper").map((p) => p.id)).toEqual(["a", "c"]);
  });

  it("narrows a box slice to its tagged members, in the box's order", () => {
    const b = box("b1", ["d", "c", "a"]);
    expect(stripProjects(projects, b, "b", "paper").map((p) => p.id)).toEqual(["c", "a", "b"]);
    expect(stripProjects(projects, b, "d", "other").map((p) => p.id)).toEqual(["d"]);
  });

  it("is walked by the station ring the same way", () => {
    useProjectsStore.setState({ projects, activeId: "b" });
    useTabsStore.setState({ scope: "b" });
    useBoxSliceStore.getState().setSliceTag("paper");
    expect(projectStations()).toEqual([null, "a", "c", "b"]);
  });

  it("drops a filter no project carries any more", () => {
    useBoxSliceStore.getState().setSliceTag("paper");
    useBoxSliceStore.getState().dropTagIfGone(projects);
    expect(useBoxSliceStore.getState().sliceTag).toBe("paper");
    useBoxSliceStore.getState().dropTagIfGone([proj("x", ["other"])]);
    expect(useBoxSliceStore.getState().sliceTag).toBeNull();
  });
});

describe("the search's tags", () => {
  const projects = [
    proj("Thesis", ["paper", "uni"], "active", 1),
    proj("Grant", ["paper"], "inactive", 2),
    proj("Paperless", [], "active", 3),
  ];
  const rows = (query: string) =>
    projectSearchRows({ projects, boxes: [], query, sliced: false, allProjectsLabel: "All" });

  it("matches projects by tag and lists the matching tags after the open projects", () => {
    expect(rows("pap").map(searchRowId)).toEqual([
      "project-Thesis",
      "project-Paperless",
      "tag-paper",
      "project-Grant",
    ]);
    const tag = rows("pap").find((r) => r.kind === "tag");
    expect(tag && searchRowName(tag, "All")).toBe("#paper");
    expect(tag?.kind === "tag" && tag.count).toBe(2);
  });

  it("searches tags only after a #, tag rows first; a bare # lists every tag and tagged project", () => {
    expect(rows("#pap").map(searchRowId)).toEqual(["tag-paper", "project-Thesis", "project-Grant"]);
    expect(rows("#").map(searchRowId)).toEqual(["tag-paper", "tag-uni", "project-Thesis", "project-Grant"]);
  });
});

describe("renameTag", () => {
  it("writes every project carrying the tag, and only those", async () => {
    invoke.mockImplementation((cmd: string, args: { categories: string[] }) =>
      Promise.resolve(cmd === "set_project_categories" ? args.categories : undefined),
    );
    useProjectsStore.setState({ projects: [proj("a", ["x", "y"]), proj("b", ["y"]), proj("c", ["z"])] });
    expect(await useProjectsStore.getState().renameTag("Y", "x")).toBe(2);
    const calls = invoke.mock.calls.filter(([cmd]) => cmd === "set_project_categories").map(([, a]) => a);
    expect(calls).toEqual([
      { projectId: "a", categories: ["x"] },
      { projectId: "b", categories: ["x"] },
    ]);
    const byId = Object.fromEntries(useProjectsStore.getState().projects.map((p) => [p.id, p.categories]));
    expect(byId).toEqual({ a: ["x"], b: ["x"], c: ["z"] });
  });
});
