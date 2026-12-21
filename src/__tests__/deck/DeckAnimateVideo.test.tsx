/**
 * Animate's video block: the trim, the sound switch, the poster picker and
 * replacing a clip. The panel edits through `onSlideChange(patch)`, so each test
 * applies the patch to the slide it was given and reads the result.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { type Interstitial, type Slide, blankSlide } from "../../lib/viewers/deck/model";

const openDialog = vi.fn();
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: (...a: unknown[]) => openDialog(...a) }));

import { DeckAnimate } from "../../components/embed/deck/DeckAnimate";

function slideWith(after: Partial<Interstitial> & { src: string }): Slide {
  return {
    ...blankSlide(1),
    after: { id: "g1", fit: "contain", background: "#000000", advance: { on: "manual" }, poster: 0, ...after },
  };
}

function panel(slide: Slide, extra: Partial<Parameters<typeof DeckAnimate>[0]> = {}) {
  let current = slide;
  const onSlideChange = vi.fn((patch: (s: Slide) => Slide) => {
    current = patch(current);
  });
  render(
    <DeckAnimate
      slide={slide}
      selection={new Set()}
      onObjectsChange={() => {}}
      onSlideChange={onSlideChange}
      previewStep={0}
      onPreviewStep={() => {}}
      toDeckRelative={(p) => p.replace("/abs/", "")}
      {...extra}
    />,
  );
  return { after: () => current.after, onSlideChange };
}

beforeEach(() => openDialog.mockReset());

describe("a video in Animate", () => {
  it("trims by seconds and drops an end that is not after the start", () => {
    const { after } = panel(slideWith({ src: "a.mp4" }));
    fireEvent.change(screen.getByPlaceholderText("0"), { target: { value: "2.5" } });
    expect(after()?.start).toBe(2500);
    fireEvent.change(screen.getByPlaceholderText("—"), { target: { value: "9" } });
    expect(after()?.end).toBe(9000);
    fireEvent.change(screen.getByPlaceholderText("0"), { target: { value: "12" } });
    expect(after()?.start).toBe(12000);
    expect(after()).not.toHaveProperty("end");
    fireEvent.change(screen.getByPlaceholderText("0"), { target: { value: "0" } });
    expect(after()).not.toHaveProperty("start");
  });

  it("sound is off by default and a checkbox away", () => {
    const { after } = panel(slideWith({ src: "a.mp4" }));
    const box = screen.getByLabelText("Play sound") as HTMLInputElement;
    expect(box.checked).toBe(false);
    fireEvent.click(box);
    expect(after()?.sound).toBe(true);
  });

  it("shows no video controls for a GIF, and the number poster stays", () => {
    panel(slideWith({ src: "a.gif" }));
    expect(screen.queryByLabelText("Play sound")).toBeNull();
    expect(screen.queryByText("Start (s)")).toBeNull();
  });

  it("says plainly when this computer cannot play the clip", () => {
    panel(slideWith({ src: "a.mp4" }), { videoUnplayable: true });
    expect(screen.getByText("This video can't play on this computer: try MP4 with H.264")).toBeTruthy();
  });

  it("loads the clip only when the author asks for a poster frame", () => {
    const onLoadVideo = vi.fn();
    panel(slideWith({ src: "a.mp4", poster: 4200 }), { onLoadVideo });
    expect(onLoadVideo).not.toHaveBeenCalled();
    expect(screen.getByText("Poster at 4.2 s")).toBeTruthy();
    fireEvent.click(screen.getByText("Choose poster frame…"));
    expect(onLoadVideo).toHaveBeenCalledTimes(1);
  });

  it("replacing a clip keeps its id and look, and starts the poster and trim afresh", async () => {
    openDialog.mockResolvedValue("/abs/clips/new.webm");
    const { after } = panel(
      slideWith({ src: "old.mp4", poster: 5000, start: 1000, end: 3000, sound: true, fit: "cover", background: "#123456" }),
    );
    await act(async () => void fireEvent.click(screen.getByText("Replace file…")));
    expect(after()).toEqual({
      id: "g1",
      src: "clips/new.webm",
      fit: "cover",
      background: "#123456",
      advance: { on: "manual" },
      poster: 0,
      sound: true,
    });
  });

  it("replacing a video by a GIF drops every video-only field", async () => {
    openDialog.mockResolvedValue("/abs/x.gif");
    const { after } = panel(slideWith({ src: "old.mp4", poster: 5000, start: 1000, sound: true }));
    await act(async () => void fireEvent.click(screen.getByText("Replace file…")));
    expect(after()?.src).toBe("x.gif");
    expect(after()?.poster).toBe(0);
    expect(after()).not.toHaveProperty("start");
    expect(after()).not.toHaveProperty("sound");
  });

  it("offers GIFs and videos in the file dialog", async () => {
    openDialog.mockResolvedValue(null);
    panel({ ...blankSlide(1) });
    await act(async () => void fireEvent.click(screen.getByText("Add a GIF or video…")));
    const filter = openDialog.mock.calls[0][0].filters[0];
    expect(filter.extensions).toEqual(expect.arrayContaining(["gif", "mp4", "webm", "mov", "mkv", "m4v", "ogv"]));
  });
});
