/**
 * Animate's poster picker: "Use this frame" right after a scrub waits for the
 * element's seek, so the still saved under the new time is the new frame.
 */

import { describe, it, expect, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";

const draw = vi.fn();
vi.mock("../../components/embed/deck/gifPlayback", () => ({
  drawVideoFrame: (...a: unknown[]) => draw(...a),
}));

import { DeckVideoPoster } from "../../components/embed/deck/DeckVideoPoster";
import { en } from "../../lib/i18n";

describe("DeckVideoPoster", () => {
  it("waits for a running seek before it draws the frame", async () => {
    draw.mockResolvedValue(new Uint8Array([1]));
    const onPick = vi.fn();
    const { container } = render(
      <DeckVideoPoster url="blob:x" failed={false} posterMs={0} onLoad={vi.fn()} onPick={onPick} onBroken={vi.fn()} />,
    );
    const video = container.querySelector("video")!;
    Object.defineProperty(video, "duration", { configurable: true, value: 10 });
    fireEvent.loadedMetadata(video);
    let seeking = true;
    Object.defineProperty(video, "seeking", { configurable: true, get: () => seeking });
    await act(async () => {
      fireEvent.click(screen.getByText(en["deckAnimate.posterUseBtn"]));
    });
    expect(draw).not.toHaveBeenCalled();
    expect(onPick).not.toHaveBeenCalled();
    seeking = false;
    await act(async () => {
      video.dispatchEvent(new Event("seeked"));
    });
    expect(draw).toHaveBeenCalledTimes(1);
    expect(onPick).toHaveBeenCalledTimes(1);
  });
});
