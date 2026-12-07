/**
 * In fullscreen the header slides in under the pointer (shell.css
 * `.app-header.is-autohide`), so a project pill is hovered mid-slide. The card
 * must follow the pill to where it comes to rest, not stay at the first measure
 * (which sat up to 40 px too high and covered the pill).
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue(0) }));

import { useProjectHoverCard, ANCHOR_SETTLE_MS } from "../../components/projects/ProjectHoverCard";
import type { ProjectEntry } from "../../types";

const project: ProjectEntry = {
  id: "a",
  name: "Project a",
  status: "active",
  position: 0,
  local_file: "/tmp/a/project.json",
  directory: "/tmp/a",
};

function pillAt(rect: { top: number }) {
  const el = document.createElement("div");
  document.body.appendChild(el);
  el.getBoundingClientRect = () =>
    ({ left: 100, width: 80, top: rect.top, bottom: rect.top + 24, right: 180, height: 24 }) as DOMRect;
  return el;
}

describe("project hover card anchor settle", () => {
  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = "";
  });

  it("follows a pill that is still sliding in, then stops measuring", async () => {
    vi.useFakeTimers({
      toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance", "setTimeout"],
    });
    const rect = { top: -30 };
    const el = pillAt(rect);
    const { result } = renderHook(() => useProjectHoverCard(project));

    await act(async () => {
      await result.current.open(el);
    });
    expect(result.current.popupPos).toEqual({ x: 140, y: -6, alignment: "center" });

    // The header reaches its resting place.
    rect.top = 4;
    await act(async () => {
      vi.advanceTimersByTime(50);
    });
    expect(result.current.popupPos?.y).toBe(28);

    // Past the settle window nothing re-measures.
    await act(async () => {
      vi.advanceTimersByTime(ANCHOR_SETTLE_MS);
    });
    rect.top = 200;
    await act(async () => {
      vi.advanceTimersByTime(100);
    });
    expect(result.current.popupPos?.y).toBe(28);
  });
});
