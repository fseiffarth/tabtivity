/**
 * The phone as a clicker for a deck the desktop is presenting
 * (`docs/phone_deck_plan.md` decision 9, Step 3): the talk's place, the slide's
 * notes, the clock, and Previous / Next under the thumb. The phone draws no
 * slides. It sends only the five presses the sidecar allows (`stepPresenting`),
 * each naming the stop it saw, so a double tap moves the talk one stop.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useT } from "../../../../src/lib/i18n";
import { isUntested } from "../../../../src/lib/untested";
import { ApiError, stepPresenting, type PresentAction, type PresentingTalk } from "../../api";
import { useBackLayer } from "../../backStack";
import { CloseIcon } from "../../glyphs";
import { holdScreenAwake } from "../../voiceSession";
import { NOTES_SIZE_KEY, clickerKey, elapsedNow, formatElapsed, parseNotesSize, stepDots, stepNotesSize } from "./clickerLogic";
import { usePresenting } from "./usePresenting";
import "../../clicker.css";

/** While the clicker is open the talk is asked for every second. */
export const CLICKER_POLL = 1_000;

function readNotesSize(): number {
  try {
    return parseNotesSize(localStorage.getItem(NOTES_SIZE_KEY));
  } catch {
    return parseNotesSize(null);
  }
}

type Problem = "ended" | "desktop" | "failed";

export function DeckClicker({ projectId, talkId, onClose }: { projectId: string; talkId: string; onClose: () => void }) {
  const t = useT();
  const { talks, receivedAt, desktopAvailable, reload } = usePresenting(projectId, CLICKER_POLL);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [size, setSize] = useState(readNotesSize);
  const [now, setNow] = useState(() => Date.now());
  // The last row seen, so a talk that ends keeps its name on the screen.
  const lastTalk = useRef<PresentingTalk | null>(null);
  const live = talks?.find((talk) => talk.id === talkId) ?? null;
  if (live) lastTalk.current = live;
  const talk = live ?? lastTalk.current;
  const ended = problem === "ended" || (talks !== null && !live);

  useBackLayer(onClose);

  // The clock runs on locally between polls.
  useEffect(() => {
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(tick);
  }, []);

  // The screen stays on while the clicker is open: the page asks for the lock
  // again whenever it comes back to the screen.
  useEffect(() => holdScreenAwake(window), []);

  const talkRef = useRef(talk);
  talkRef.current = talk;
  const endedRef = useRef(ended);
  endedRef.current = ended;
  const press = useCallback((action: PresentAction) => {
    const current = talkRef.current;
    if (!current || endedRef.current) return;
    setProblem(null);
    stepPresenting(projectId, current.id, action, action === "black" ? undefined : current.stop).then(
      () => reload(),
      (error: unknown) => {
        const code = error instanceof ApiError ? error.code : "";
        setProblem(code === "not_presenting" || code === "decks_off" ? "ended" : code === "desktop_unavailable" ? "desktop" : "failed");
      },
    );
  }, [projectId, reload]);

  // A Bluetooth clicker or a keyboard.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const action = clickerKey(e);
      if (!action) return;
      e.preventDefault();
      if (!e.repeat) press(action);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [press]);

  const resize = (dir: 1 | -1) => setSize((current) => {
    const next = stepNotesSize(current, dir);
    try {
      localStorage.setItem(NOTES_SIZE_KEY, String(next));
    } catch {
      // Not remembered; this talk still uses it.
    }
    return next;
  });

  const name = talk?.name ?? "";
  const message = ended ? t("mobile.clicker.ended")
    : !desktopAvailable || problem === "desktop" ? t("mobile.clicker.noDesktop")
    : problem === "failed" ? t("mobile.clicker.pressFailed") : null;
  const dots = talk ? stepDots(talk.step, talk.steps) : [];
  const off = !talk || ended;
  const notes = talk?.notes.trim() ?? "";

  return <div className="clicker" role="dialog" aria-modal="true" aria-label={t("mobile.clicker.title")}>
    <header className="clicker-head">
      <button className="clicker-close" onClick={onClose} aria-label={t("mobile.clicker.close")} title={t("mobile.clicker.close")}><CloseIcon size="1.2em" /></button>
      <div className="clicker-title">
        <h2>{name || t("mobile.clicker.title")}</h2>
        <small>{t("mobile.clicker.title")}{isUntested("mobile.deck.clicker") && <span className="untested">{t("mobile.outbox.untested")}</span>}</small>
      </div>
      {talk && <span className={`clicker-clock${talk.paused ? " is-paused" : ""}`} aria-label={t("mobile.clicker.elapsed")}>
        {formatElapsed(elapsedNow(talk.elapsedMs, talk.paused, receivedAt, now))}{talk.paused && <small>{t("mobile.clicker.paused")}</small>}
      </span>}
    </header>

    {message && <p className={`clicker-note${ended ? " is-ended" : ""}`} role="status">{message}{ended && <small>{t("mobile.clicker.endedHint")}</small>}</p>}

    {talk ? <>
      <div className="clicker-where">
        <strong>{t("mobile.clicker.slide", { slide: talk.slide, total: talk.total })}</strong>
        {talk.steps > 1 && <span className="clicker-dots" role="img" aria-label={t("mobile.clicker.step", { step: talk.step, steps: talk.steps })}>
          {dots.map((lit, i) => <i key={i} className={lit ? "is-on" : undefined} />)}
        </span>}
        {talk.overlays !== undefined && talk.overlays > 1 && talk.overlay !== undefined
          && <small>{t("mobile.clicker.overlay", { overlay: talk.overlay, overlays: talk.overlays })}</small>}
        {talk.black && <span className="clicker-black-badge">{t("mobile.clicker.blackOn")}</span>}
      </div>

      <section className="clicker-notes" aria-label={t("mobile.clicker.notes")} style={{ fontSize: `${size}px` }}>
        {notes ? <p>{talk.notes}</p> : <p className="is-empty">{t("mobile.clicker.noNotes")}</p>}
      </section>

      <div className="clicker-tools">
        <button onClick={() => resize(-1)} aria-label={t("mobile.clicker.notesSmaller")} title={t("mobile.clicker.notesSmaller")}>A−</button>
        <button onClick={() => resize(1)} aria-label={t("mobile.clicker.notesLarger")} title={t("mobile.clicker.notesLarger")}>A+</button>
        <button onClick={() => press("prev_slide")} disabled={off}><span aria-hidden="true">⇤</span> {t("mobile.clicker.prevSlide")}</button>
        <button onClick={() => press("next_slide")} disabled={off}>{t("mobile.clicker.nextSlide")} <span aria-hidden="true">⇥</span></button>
        <button className={talk.black ? "is-on" : undefined} aria-pressed={talk.black} onClick={() => press("black")} disabled={off}>{t("mobile.clicker.black")}</button>
      </div>

      <div className="clicker-pad">
        <button className="clicker-prev" onClick={() => press("prev")} disabled={off}><span aria-hidden="true">‹</span><span>{t("mobile.clicker.prev")}</span></button>
        <button className="clicker-next" onClick={() => press("next")} disabled={off}><span aria-hidden="true">›</span><span>{t("mobile.clicker.next")}</span></button>
      </div>
    </> : !ended && <p className="clicker-note">{t("mobile.clicker.waiting")}</p>}
  </div>;
}
