// The prompt pinned over the phone's chat while the answer under it is read.
import { useT } from "../../../../src/lib/i18n";
import { useCallback, useRef, useState, type RefObject } from "react";
import { isUntested } from "../../../../src/lib/untested";

/** The pinned prompt's gap below the top of the chat (px), and its height
 * before it was first drawn: two lines of `.readable-pinned-prompt`. */
const PINNED_PROMPT_GAP = 6;
const PINNED_PROMPT_HEIGHT = 56;

export function usePinnedPrompt(readableHost: RefObject<HTMLElement>) {
  /** The prompt the answer at the top of Focus belongs to — the last one
   * that starts above the scroll position — while its bubble is scrolled off
   * the top, pinned there so that answer is read against the question that
   * asked for it; empty while any prompt bubble is in view, that one or a
   * newer one further down (the reader already shows a prompt, and a pinned
   * older one would read as the question to the answer below it). Read off
   * the chat as drawn (`data-prompt`), so the stored session and the screen
   * reading pin alike, with the bubble's own time (`.transcript-time`). A
   * prompt the read left behind "Show earlier turns" rides on that button,
   * so the turn that opens on its answers pins it too. The subagent index sticks over the top of the chat:
   * a bubble behind it is out of sight too, and the pin sits under it
   * (`pinnedTop`, px below the view's top) — drawn over it, it was hidden.
   * A question card (`.transcript-screen`: the live dialog, an asked or an
   * unread one) in the strip the pin covers takes it down: drawn over the
   * card, it hid the question being asked. */
  const [pinnedPrompt, setPinnedPrompt] = useState("");
  const [pinnedTime, setPinnedTime] = useState("");
  const [pinnedTop, setPinnedTop] = useState(0);
  const pinnedPromptEl = useRef<HTMLElement | null>(null);
  /** The pin as drawn, and its last height (two lines until it was drawn):
   * the strip a question card must stay out of. */
  const pinnedButton = useRef<HTMLButtonElement | null>(null);
  const pinnedHeight = useRef(PINNED_PROMPT_HEIGHT);
  const checkPinnedPrompt = useCallback(() => {
    const stream = readableHost.current;
    const prompts = stream?.querySelectorAll<HTMLElement>("[data-prompt]") ?? [];
    const view = stream?.getBoundingClientRect();
    const index = stream?.querySelector<HTMLElement>(":scope > .chat-index");
    const top = Math.max(view?.top ?? 0, index?.getBoundingClientRect().bottom ?? 0);
    const bottom = view?.bottom ?? 0;
    setPinnedTop(top - (view?.top ?? 0));
    let owner: HTMLElement | null = null;
    for (let i = prompts.length - 1; i >= 0; i--) {
      const box = prompts[i].getBoundingClientRect();
      // A bubble with no height is one not laid out (a hidden page), not one
      // scrolled away; one wholly below the view is not read yet.
      if (box.height === 0 || box.top >= bottom) continue;
      owner = box.bottom <= top ? prompts[i] : null;
      break;
    }
    const drawn = pinnedButton.current?.offsetHeight;
    if (drawn) pinnedHeight.current = drawn;
    const strip = top + PINNED_PROMPT_GAP + pinnedHeight.current;
    if (owner && [...(stream?.querySelectorAll<HTMLElement>(".transcript-screen") ?? [])].some((card) => {
      const box = card.getBoundingClientRect();
      return box.height > 0 && box.top < strip && box.bottom > top;
    })) owner = null;
    pinnedPromptEl.current = owner;
    setPinnedPrompt((owner?.dataset.prompt ?? "").trim());
    setPinnedTime(owner?.dataset.promptTime ?? owner?.querySelector(":scope > .transcript-time")?.textContent ?? "");
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return { checkPinnedPrompt, pinnedPrompt, pinnedTime, pinnedTop, pinnedPromptEl, pinnedButton };
}

/** The pin as drawn: a tap scrolls back to the prompt's own bubble. */
export function PinnedPrompt({ pin }: { pin: ReturnType<typeof usePinnedPrompt> }) {
  const t = useT();
  const { pinnedPrompt, pinnedTime, pinnedTop, pinnedPromptEl, pinnedButton } = pin;
  return pinnedPrompt && <button ref={pinnedButton} className="readable-pinned-prompt" style={pinnedTop ? { top: pinnedTop + PINNED_PROMPT_GAP } : undefined} aria-label={t("mobile.focus.lastPrompt")}
          onClick={() => pinnedPromptEl.current?.scrollIntoView({ block: "start", behavior: "smooth" })}>
          <span className="readable-pinned-prompt-text">{pinnedPrompt}</span>
          {pinnedTime && <small className="transcript-time">{pinnedTime}</small>}
          {isUntested("mobile.focus.pinnedPrompt") && <em>{t("mobile.focus.untested")}</em>}
        </button>;
}
