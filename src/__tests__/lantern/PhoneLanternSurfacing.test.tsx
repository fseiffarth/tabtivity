/**
 * Surfacing on the phone's Quay deck (plan C4): a tab that starts asking
 * flies its lamp from its mooring into the front card, and the card drops in;
 * calm only fades the card; the first answer and a card already on the deck
 * fly nothing.
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActivityTab } from "../../../mobile-web/src/api";
import { QuayDeck, type QuayDeckProps } from "../../../mobile-web/src/components/lantern/QuayDeck";
import { quayCards } from "../../../mobile-web/src/components/lantern/quayOrder";
import { CheckIcon } from "../../../mobile-web/src/glyphs";

function tab(id: string, status: ActivityTab["agent_status"]): ActivityTab {
  return { id, label: id, kind: "agent", agent_label: "Claude", agent_status: status, available: true, viewer_busy: false, project_id: "p1", project_label: "Alpha" };
}

const calls: { element: Element; frames: Keyframe[] }[] = [];
const original = (Element.prototype as { animate?: unknown }).animate;

beforeEach(() => {
  calls.length = 0;
  (Element.prototype as unknown as { animate: (frames: Keyframe[]) => void }).animate = function animate(this: Element, frames: Keyframe[]) {
    calls.push({ element: this, frames });
  };
});

afterEach(() => {
  cleanup();
  (Element.prototype as { animate?: unknown }).animate = original;
  vi.restoreAllMocks();
  document.documentElement.removeAttribute("data-ui");
});

function props(asking: ActivityTab[], loaded: boolean, calm = false): QuayDeckProps {
  return {
    cards: quayCards(asking, [], []),
    loaded,
    now: 0,
    calm,
    openTab: () => {},
    continueKey: () => null,
    continuing: null,
    onContinue: () => {},
    alertOpener: () => undefined,
    alertIcon: () => CheckIcon,
    alertTime: () => "",
    alertDoneLabel: () => "",
    finishing: null,
    onFinish: () => {},
    onLamp: () => {},
  };
}

/** A mooring lamp on the page, as `MooringLamps` draws one. */
function mooring(tabId: string) {
  const host = document.createElement("div");
  host.className = "ln-mooring";
  host.innerHTML = `<button data-ln-tab="${tabId}"><span class="ln-lamp"></span></button>`;
  document.body.appendChild(host);
  return host;
}

describe("Surfacing", () => {
  it("flies the lamp of a tab that just started asking and drops its card in", () => {
    document.documentElement.setAttribute("data-ui", "lantern");
    const host = mooring("ask");
    // jsdom lays nothing out: the mooring lamp (32 px) sits below the card's (20 px).
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function rect(this: Element) {
      const moored = !!this.closest(".ln-mooring");
      return { left: moored ? 40 : 10, top: moored ? 300 : 20, width: moored ? 32 : 20, height: moored ? 32 : 20 } as DOMRect;
    });
    const view = render(<QuayDeck {...props([], true)} />);
    expect(calls).toHaveLength(0);
    view.rerender(<QuayDeck {...props([tab("ask", "question")], true)} />);
    const card = view.container.querySelector(".ln-quay-card");
    const lamp = card?.querySelector(".ln-lamp");
    // The core draws the tab kind's symbol, not the CLI's letter.
    expect(lamp?.querySelector(".ln-lamp-glyph svg")).not.toBeNull();
    expect(lamp?.querySelector(".ln-lamp-monogram")).toBeNull();
    expect(calls.map((call) => call.element)).toEqual([card, lamp]);
    // From the mooring lamp's centre (56, 316) to the card lamp's (20, 30), at 32/20.
    expect(calls[1].frames[0].transform).toBe("translate(36px, 286px) scale(1.6)");
    // Every frame moves only transform and opacity.
    for (const call of calls) for (const frame of call.frames) for (const key of Object.keys(frame)) expect(["transform", "opacity"]).toContain(key);
    // Drawn again with the same card: nothing flies.
    view.rerender(<QuayDeck {...props([tab("ask", "question")], true)} />);
    expect(calls).toHaveLength(2);
    host.remove();
  });

  it("only fades the card in under calm", () => {
    const view = render(<QuayDeck {...props([], true, true)} />);
    view.rerender(<QuayDeck {...props([tab("ask", "question")], true, true)} />);
    expect(calls).toHaveLength(1);
    expect(calls[0].frames).toEqual([{ opacity: 0 }, { opacity: 1 }]);
  });

  it("flies nothing for the first answer", () => {
    const view = render(<QuayDeck {...props([], false)} />);
    view.rerender(<QuayDeck {...props([tab("ask", "question")], true)} />);
    expect(calls).toHaveLength(0);
  });
});
