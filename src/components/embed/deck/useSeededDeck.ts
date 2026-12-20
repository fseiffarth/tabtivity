/**
 * A deck window's own copy of the deck, built from the seed the editor sent:
 * the parsed deck, its base plate, text metrics, images, GIF clips and fonts.
 * Shared by the audience window and the speaker window — each is its own
 * webview with its own heap and `document`, so each loads its own assets from
 * the deck's path over the confined file commands; only the sidecar text
 * crosses as an event payload (`lib/viewers/deck/present`).
 */

import { useEffect, useMemo, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import type { PresentSeed } from "../../../lib/viewers/deck/present";
import type { Deck } from "../../../lib/viewers/deck/model";
import { parseDeck, pdfPathForDeck } from "../../../lib/viewers/deck/sidecar";
import { type TextMetrics, loadMetrics } from "../../../lib/viewers/deck/fonts";
import { loadBase } from "./deckBase";
import { useDeckFonts } from "./deckFonts";
import { dirOf, interstitialsOf, resolveRel, useDeckGifs, useDeckImages } from "./deckAssets";

export function useSeededDeck(seed: PresentSeed | null) {
  const [deck, setDeck] = useState<Deck | null>(null);
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [metrics, setMetrics] = useState<TextMetrics | null>(null);
  /** The base PDF is being read and parsed: the slides say "Loading" rather
   *  than standing as empty white pages (a big lecture PDF takes seconds). */
  const [plateLoading, setPlateLoading] = useState(true);

  useEffect(() => {
    let live = true;
    void loadMetrics().then((m) => {
      if (live) setMetrics(m);
    });
    return () => {
      live = false;
    };
  }, []);

  // A re-seed whose sidecar does not parse keeps the deck already up.
  useEffect(() => {
    if (!seed) return;
    const parsed = parseDeck(seed.deck);
    if (!parsed.error) setDeck(parsed.deck);
  }, [seed]);

  useEffect(() => {
    if (!seed || !deck) return;
    let cancelled = false;
    let opened: PDFDocumentProxy | null = null;
    const basePath = resolveRel(dirOf(seed.path), deck.base ?? pdfPathForDeck(seed.path));
    setPlateLoading(true);
    void (async () => {
      try {
        opened = (await loadBase(basePath, seed.scope)).doc;
      } catch {
        // No plate: the layers still present. The editor shows the same deck
        // and reports the problem there; a talk in progress should not gain an
        // error banner on the projector.
        if (!cancelled) setPlateLoading(false);
        return;
      }
      if (cancelled) opened.loadingTask.destroy();
      else {
        setDoc(opened);
        setPlateLoading(false);
      }
    })();
    return () => {
      cancelled = true;
      opened?.loadingTask.destroy();
      setDoc(null);
    };
    // Re-anchoring is the editor's job; this window only needs the pages.
    // Keyed on the resolved base path so a re-seed with the same plate does not
    // tear down and re-open the document mid-talk.
  }, [seed?.path, seed?.scope, deck?.base]);

  const interstitials = useMemo(() => interstitialsOf(deck), [deck]);
  const { assets } = useDeckImages(deck, seed?.path ?? "", seed?.scope ?? null);
  const { gifs } = useDeckGifs(interstitials, seed?.path ?? "", seed?.scope ?? null);
  // This window installs its own `@font-face` rules and registers its own
  // metrics rather than being handed the editor's: the same reason
  // `deckAssets` exists (#120).
  useDeckFonts(deck, seed?.path ?? "", seed?.scope ?? null, metrics);

  return { deck, doc, plateLoading: plateLoading && !doc, metrics, assets, gifs };
}
