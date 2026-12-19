import { useCallback, useEffect, useRef, useState } from "react";
import { CloseIcon } from "../glyphs";
import { useT } from "../../../src/lib/i18n";
import { isUntested } from "../../../src/lib/untested";
import { getBoard, type BoardMessage, type MobileBoard } from "../api";
import { describeFailure } from "../connection";
import { useBackLayer } from "../backStack";

/** `14:05`, or `Mon 14:05` for a message older than a day. */
function when(atMs: number): string {
  const at = new Date(atMs);
  const time = at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return Date.now() - atMs > 24 * 3600 * 1000 ? `${at.toLocaleDateString([], { weekday: "short" })} ${time}` : time;
}

/**
 * The project's Board, read-only (the project screen's drawer, Board): every
 * message between the project's agent tabs in one timeline (direct ones, posts
 * to all, the user's own, app events), who has read what, and the files the
 * tabs have claimed. The phone host reads the project's saved messages itself,
 * window open or not; the round counter and Stop live on the desktop. ↻ and
 * coming back to the app ask again. Nothing here writes.
 */
export function BoardSheet({ projectId, label, onClose }: { projectId: string; label: string; onClose: () => void }) {
  useBackLayer(onClose);
  const t = useT();
  const [board, setBoard] = useState<MobileBoard | null>(null);
  const [outdated, setOutdated] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const inFlight = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    setBusy(true);
    setError("");
    try {
      const next = await getBoard(projectId, controller.signal);
      if (controller.signal.aborted) return;
      if ("outdated" in next) {
        setOutdated(true);
        setBoard(null);
      } else {
        setOutdated(false);
        setBoard(next);
      }
    } catch (cause) {
      if (controller.signal.aborted) return;
      setError(describeFailure(cause));
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }, [projectId]);

  useEffect(() => {
    void load();
    return () => inFlight.current?.abort();
  }, [load]);

  useEffect(() => {
    const onVisible = () => { if (document.visibilityState === "visible") void load(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [load]);

  const names = new Map((board?.tabs ?? []).map((tab) => [tab.id, tab.label]));
  const tabName = (id: string | null) => (id ? names.get(id) : undefined) ?? t("mobile.board.unknownTab");
  const sender = (message: BoardMessage) => message.kind === "user" ? t("mobile.board.you") : message.kind === "host" ? t("mobile.board.app") : tabName(message.from);
  const recipient = (message: BoardMessage) => message.board ? t("mobile.board.everyone") : tabName(message.to);
  const body = (message: BoardMessage) => {
    if (!message.event) return message.text;
    if (message.event.event === "claim_conflict") {
      return t("mobile.board.claimConflict", { tab: tabName(message.event.tab), paths: (message.event.paths ?? []).join(", ") });
    }
    return t("mobile.board.eventOther", { event: message.event.event });
  };

  const live = board && board.on && board.available;
  const messages = live ? board.messages : [];
  const claims = live ? board.claims : [];

  return <div className="sheet-backdrop" role="presentation" onClick={onClose}>
    <section className="option-sheet board-sheet" role="dialog" aria-modal="true" aria-label={t("mobile.board.title", { label })} onClick={(event) => event.stopPropagation()}>
      <span className="sheet-grip" aria-hidden="true" />
      <header>
        <button className="sheet-close" onClick={onClose} aria-label={t("mobile.board.close")}><CloseIcon size="1em" /></button>
        <h2>{t("mobile.board.title", { label })} {isUntested("mobile.project.board") && <small>{t("mobile.newTab.untested")}</small>}</h2>
        <span className="sheet-close" aria-hidden="true" />
      </header>

      {error && <p className="sheet-note error" role="alert">{t("mobile.board.failed", { error })}</p>}
      {busy && !board && !outdated && !error && <p className="sheet-note">{t("mobile.board.loading")}</p>}
      {outdated && <p className="sheet-note">{t("mobile.board.hostOld")}</p>}
      {board && !board.on && <p className="sheet-note">{t("mobile.board.off")}</p>}
      {board && board.on && !board.available && <p className="sheet-note error" role="alert">{t("mobile.board.unavailable")}</p>}
      {live && messages.length === 0 && claims.length === 0 && <p className="sheet-note">{t("mobile.board.empty")}</p>}

      {live && <div className="git-body board-body">
        {claims.length > 0 && <>
          <h3 className="git-section">{t("mobile.board.claims", { count: claims.length })}</h3>
          <ul className="git-rows">
            {claims.map((claim, index) => <li key={`${claim.tab}-${index}`}>
              <small>{tabName(claim.tab)} · {when(claim.atMs)}</small>
              <span>{claim.paths.join(", ")}{claim.note && <em className="git-quiet"> · {claim.note}</em>}</span>
            </li>)}
          </ul>
        </>}

        {messages.length > 0 && <>
          <h3 className="git-section">{t("mobile.board.messages", { count: messages.length })}</h3>
          <ul className="git-rows board-messages">
            {messages.map((message) => <li key={message.id} className={message.kind === "user" ? "current" : undefined}>
              <small>
                {message.kind === "host" ? sender(message) : t("mobile.board.route", { from: sender(message), to: recipient(message) })}
                {" · "}{when(message.atMs)}
                {message.kind !== "host" && !message.board && !message.read && <> · {t("mobile.board.unread")}</>}
                {message.kind !== "host" && message.board && message.readBy.length > 0 && <> · {t("mobile.board.read")} {message.readBy.map(tabName).join(", ")}</>}
              </small>
              <span className="board-text">{body(message)}</span>
            </li>)}
          </ul>
        </>}
        <p className="sheet-note">{t("mobile.board.readOnly")}</p>
      </div>}

      <div className="mobile-schedule-actions">
        <button disabled={busy} onClick={() => void load()}>↻ {t("mobile.board.refresh")}</button>
        <button className="primary" onClick={onClose}>{t("mobile.board.done")}</button>
      </div>
    </section>
  </div>;
}
