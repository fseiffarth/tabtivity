/**
 * Which listed commits the upstream lacks (`lib/gitTimeline`): the hollow
 * "not pushed" dot and sub-line word in the Git view's history.
 */
import { describe, expect, it } from "vitest";
import { parseRefs, unpushedHashes } from "../../lib/gitTimeline";

const commit = (hash: string, parents: string[], refs = "") => ({ hash, parents, refs });

describe("parseRefs", () => {
  it("drops HEAD and the arrow, keeps tags and remotes", () => {
    expect(parseRefs("HEAD -> main, origin/main, tag: v1")).toEqual(["main", "origin/main", "tag: v1"]);
    expect(parseRefs("HEAD")).toEqual([]);
    expect(parseRefs("")).toEqual([]);
  });
});

describe("unpushedHashes", () => {
  it("is every commit newer than the upstream's tip on a straight line", () => {
    const log = [
      commit("c", ["b"], "HEAD -> main"),
      commit("b", ["a"]),
      commit("a", [], "origin/main"),
    ];
    expect([...unpushedHashes(log, "origin/main", 2)].sort()).toEqual(["b", "c"]);
  });

  it("follows the parents across a merge, not the list order", () => {
    // `m` merges a side branch whose commit `s` sits after it in the list;
    // the upstream is at `base`, so `m`, `s` and `top` are all missing there.
    const log = [
      commit("top", ["m"], "HEAD -> main"),
      commit("m", ["x", "s"]),
      commit("s", ["base"]),
      commit("x", ["base"], "origin/main"),
      commit("base", []),
    ];
    expect([...unpushedHashes(log, "origin/main", 3)].sort()).toEqual(["m", "s", "top"]);
  });

  it("takes the newest `ahead` when the upstream's tip is not in the list", () => {
    const log = [commit("c", ["b"]), commit("b", ["a"]), commit("a", [])];
    expect([...unpushedHashes(log, "origin/main", 2)]).toEqual(["c", "b"]);
    expect([...unpushedHashes(log, undefined, 1)]).toEqual(["c"]);
  });

  it("is empty when nothing is ahead or the count is unknown", () => {
    const log = [commit("a", [], "origin/main")];
    expect(unpushedHashes(log, "origin/main", 0).size).toBe(0);
    expect(unpushedHashes(log, "origin/main", undefined).size).toBe(0);
    expect(unpushedHashes([], "origin/main", 3).size).toBe(0);
  });
});
