/**
 * "Presenting <deck> · Clicker": the project screen's entry to the clicker while
 * a deck presenter runs on the desktop (`docs/phone_deck_plan.md` Step 3). It
 * polls at the screen's own cadence and draws nothing for an empty list, so a
 * project with no talk shows no trace of it. The card shape is `MarkupCard`'s.
 */
import { useState } from "react";
import { useT } from "../../../../src/lib/i18n";
import { isUntested } from "../../../../src/lib/untested";
import { PROJECT_DETAIL_POLL } from "../../api";
import { DeckClicker } from "./DeckClicker";
import { useDeckPresenting, usePresenting } from "./usePresenting";

export function PresentingCard({ projectId, enabled = true }: { projectId: string; enabled?: boolean }) {
  const t = useT();
  const { talks } = usePresenting(projectId, PROJECT_DETAIL_POLL, enabled);
  const [open, setOpen] = useState<string | null>(null);
  const rows = enabled ? talks ?? [] : [];
  return <>
    {rows.length > 0 && <section className="cards presenting-cards">{rows.map((talk) => <div key={talk.id} className="tab-card file-tab-card presenting-card">
      <div className="tab-card-head">
        <span className="tab-card-tile file" aria-hidden="true"><span className="presenting-glyph">▶</span></span>
        <div className="card tab-card-main">
          <span>
            <span className="tab-card-title"><strong>{talk.folder ? t("mobile.clicker.cardIn", { name: talk.name, folder: talk.folder }) : t("mobile.clicker.card", { name: talk.name })}</strong>{isUntested("mobile.deck.clicker") && <span className="untested">{t("mobile.outbox.untested")}</span>}</span>
            <small className="file-tab-place">{t("mobile.clicker.cardHint", { slide: talk.slide, total: talk.total })}</small>
          </span>
        </div>
      </div>
      <button className="tab-card-open" onClick={() => setOpen(talk.id)} aria-label={t("mobile.clicker.open", { name: talk.name })} />
    </div>)}</section>}
    {open !== null && <DeckClicker projectId={projectId} talkId={open} onClose={() => setOpen(null)} />}
  </>;
}

/** A deck viewer's Clicker button: shown while a talk of this deck is running.
 *  Meant for `DeckPhoneView`'s head (`headExtra`). */
export function DeckClickerEntry({ projectId, deckName, deckToken }: { projectId: string; deckName: string; deckToken?: string }) {
  const t = useT();
  const talk = useDeckPresenting(projectId, deckName, deckToken, PROJECT_DETAIL_POLL);
  const [open, setOpen] = useState(false);
  return <>
    {talk && <button className="deck-clicker-entry" onClick={() => setOpen(true)}>{t("mobile.clicker.entry")}{isUntested("mobile.deck.clicker") && <span className="untested">{t("mobile.outbox.untested")}</span>}</button>}
    {open && talk && <DeckClicker projectId={projectId} talkId={talk.id} onClose={() => setOpen(false)} />}
  </>;
}
