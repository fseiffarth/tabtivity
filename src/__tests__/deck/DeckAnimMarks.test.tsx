/**
 * The speaker view tells the speaker where a talk moves, since a PDF page
 * cannot: GIF images on a slide and the clip played after it. And while the
 * base PDF is still loading, a slide says so instead of standing as an empty
 * white page (a big lecture PDF read like a broken presenter for seconds).
 */

import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import { type ImageObject, type Slide, blankSlide, emptyDeck, sequence } from "../../lib/viewers/deck/model";
import { slideAnimations } from "../../components/embed/deck/presenter/presenterLogic";
import { PresentedSlide } from "../../components/embed/deck/DeckSlideView";
import { PresenterNotes } from "../../components/embed/deck/presenter/PresenterNotes";

function image(id: string, src: string, extra: Partial<ImageObject> = {}): ImageObject {
  return { id, kind: "image", src, fit: "contain", x: 0, y: 0, w: 0.2, h: 0.2, rot: 0, opacity: 1, ...extra };
}

const clip = { id: "g1", src: "media/loop.gif", fit: "contain" as const, background: "#000000", advance: { on: "manual" as const }, poster: 0 };

describe("slideAnimations", () => {
  it("counts visible GIF images and names the clip after the slide", () => {
    const s: Slide = {
      ...blankSlide(1),
      objects: [image("a", "media/spin.GIF"), image("b", "fig.png"), image("c", "x.gif", { hidden: true })],
      after: clip,
    };
    expect(slideAnimations(s)).toEqual({ gifs: 1, after: "loop.gif" });
    expect(slideAnimations(blankSlide(2))).toEqual({ gifs: 0, after: null });
  });
});

describe("PresenterNotes animation marks", () => {
  const deck = { ...emptyDeck("talk.pdf"), slides: [{ ...blankSlide(1), after: clip }, { ...blankSlide(2), objects: [image("a", "s.gif")] }] };
  const stops = sequence(deck);
  const notes = (at: number) =>
    render(
      <PresenterNotes
        deck={deck}
        stop={stops[at]}
        pos={1}
        total={2}
        next={{ slide: 1, n: 2 }}
        nextIsAnimation={stops[at + 1]?.kind === "interstitial"}
        doc={null}
        metrics={null}
        assets={new Map()}
        notesSize={16}
        audienceOpen={false}
        linkError={null}
        timer={null}
        wall={null}
      />,
    );

  it("says the next press plays the clip, and badges the preview", () => {
    const { container } = notes(0);
    expect(container.querySelector(".deck-presenter-anim-marks")?.textContent).toContain("Next press plays the animation loop.gif");
    expect(container.querySelector(".deck-presenter-next-label")?.textContent).toBe("Next · animation, then slide 2");
    expect(container.querySelector(".deck-presenter-next-badge")?.textContent).toBe("GIF plays first");
  });

  it("badges a video clip as a video, not a GIF", () => {
    const vdeck = { ...deck, slides: [{ ...deck.slides[0], after: { ...clip, src: "media/run.mp4" } }, deck.slides[1]] };
    const vstops = sequence(vdeck);
    const { container } = render(
      <PresenterNotes
        deck={vdeck}
        stop={vstops[0]}
        pos={1}
        total={2}
        next={{ slide: 1, n: 2 }}
        nextIsAnimation
        doc={null}
        metrics={null}
        assets={new Map()}
        notesSize={16}
        audienceOpen={false}
        linkError={null}
        timer={null}
        wall={null}
      />,
    );
    expect(container.querySelector(".deck-presenter-next-badge")?.textContent).toBe("Video plays first");
  });

  it("plays the upcoming clip in the Next frame, with the slide it lands on as a small still", () => {
    const { container } = render(
      <PresenterNotes
        deck={deck}
        stop={stops[0]}
        pos={1}
        total={2}
        next={{ slide: 1, n: 2 }}
        nextIsAnimation
        nextClip={<i className="clip-stub" />}
        doc={null}
        metrics={null}
        assets={new Map()}
        notesSize={16}
        audienceOpen={false}
        linkError={null}
        timer={null}
        wall={null}
      />,
    );
    const frame = container.querySelector(".deck-presenter-next-frame.is-clip-next");
    expect(frame?.querySelector(".clip-stub")).not.toBeNull();
    expect(frame?.querySelector(".deck-clip-tag")?.textContent).toContain("Animation");
    expect(frame?.querySelector(".deck-presenter-page")).toBeNull();
    expect(container.querySelector(".deck-presenter-next-label.is-clip")?.textContent).toContain("Next · animation");
    expect(container.querySelector(".deck-presenter-next-then > span")?.textContent).toBe("then slide 2");
    expect(container.querySelector(".deck-presenter-next-then-frame .deck-presenter-page")).not.toBeNull();
  });

  it("previews a clip after the last slide and says the talk ends after it", () => {
    const { container } = render(
      <PresenterNotes
        deck={deck}
        stop={stops[0]}
        pos={2}
        total={2}
        next={null}
        nextIsAnimation
        nextClip={<i className="clip-stub" />}
        doc={null}
        metrics={null}
        assets={new Map()}
        notesSize={16}
        audienceOpen={false}
        linkError={null}
        timer={null}
        wall={null}
      />,
    );
    expect(container.querySelector(".deck-presenter-next-frame .clip-stub")).not.toBeNull();
    expect(container.querySelector(".deck-presenter-next-then")?.textContent).toBe("then the end of the talk");
    expect(container.querySelector(".deck-presenter-next")?.textContent).toBe("Next: animation, then the end of the talk");
  });

  it("says the clip is playing while it runs", () => {
    const { container } = notes(1);
    expect(container.querySelector(".deck-presenter-anim-marks")?.textContent).toContain("Playing animation: loop.gif");
  });
});

describe("PresentedSlide while the plate loads", () => {
  const props = {
    slide: blankSlide(1),
    step: 0,
    doc: null,
    pageWidth: 400,
    pageHeight: 225,
    metrics: null,
    assets: new Map<string, string>(),
    transition: "none",
  };

  it("says Loading slides… and stays hidden", () => {
    const { container } = render(<PresentedSlide {...props} plateLoading />);
    expect(container.querySelector(".deck-presenter-page-loading")?.textContent).toBe("Loading slides…");
    expect(container.querySelector<HTMLElement>(".deck-presenter-page")?.style.visibility).toBe("hidden");
  });

  it("shows the layers at once when there is no plate at all", () => {
    const { container } = render(<PresentedSlide {...props} />);
    expect(container.querySelector(".deck-presenter-page-loading")).toBeNull();
    expect(container.querySelector<HTMLElement>(".deck-presenter-page")?.style.visibility).toBe("");
  });
});
