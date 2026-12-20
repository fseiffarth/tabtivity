/**
 * The current slide's own LaTeX, editable beside the slide — the top half of
 * the deck's TeX mode.
 *
 * A slide whose base page was compiled from a `.tex` has a frame behind it.
 * SyncTeX names the source line of a point on the page (`synctex_edit`, the PDF
 * viewer's reverse search), which finds the frame even when it lives in an
 * `\input` file rather than the main document (`lib/viewers/deck/slideTex`).
 * The author edits that frame here; Save writes it back into its file (refused
 * if the file changed since it was read) and rebuilds the main `.tex`, which
 * reloads the base plate and re-anchors the layers like any recompile.
 *
 * Drafts survive moving between slides and modes: the caller owns the map, so
 * an edit half-done on slide 4 is still there when the author comes back.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invokeTrusted } from "../../../lib/execTrust";
import { describeFileErrorKey, readFileText, writeFileBytes } from "../../../lib/files/fileAccess";
import { basename } from "../../../lib/paths";
import { useT } from "../../../lib/i18n";
import { useChordHint } from "../../../lib/shortcuts/shortcutHint";
import { synctexEdit, type TexCompileResult } from "../../../lib/viewers/tex/tex";
import { firstTexErrorLine } from "../../../lib/viewers/tex/texPreview";
import {
  PROBE_POINTS,
  frameAt,
  frameDraft,
  replaceFrame,
  type FrameSpan,
} from "../../../lib/viewers/deck/slideTex";
import { UntestedTag } from "../../common/UntestedTag";
import { CodeEditor } from "../fileViewer/CodeEditor";
import { jumpToSource } from "../fileViewer/sourceJump";

/** A draft kept for a frame, valid only while the file still holds `text`. */
export interface SlideTexDraft {
  text: string;
  draft: string;
}

export interface DeckSlideTexProps {
  /** Absolute path of the base PDF, or null for a slide with no base page. */
  pdfPath: string | null;
  /** 1-based base page of the slide. */
  page: number;
  /** The slide's page box in points (SyncTeX's coordinates). */
  pageWidth: number;
  pageHeight: number;
  scope: string | null;
  /** Absolute path of the `.tex` that builds the base PDF. */
  mainTex: string;
  /** Changes whenever the base plate was reloaded, so the frame is found again. */
  reloadKey: unknown;
  /** False while a remote project's host is not connected: nothing is asked. */
  reachable: boolean;
  /** A LaTeX engine is installed: Save can rebuild, not only write. */
  canCompile: boolean;
  drafts: Map<string, SlideTexDraft>;
  /** Write the deck's own pending edits before the reload a rebuild causes. */
  beforeRebuild: () => Promise<void>;
  /** The base PDF was rebuilt: reload it. */
  onRebuilt: () => void;
}

type Lookup =
  | { status: "looking" }
  | { status: "none" }
  | { status: "found"; file: string; span: FrameSpan };

type Message = { tone: "ok" | "error"; text: string } | null;

const draftKey = (file: string, span: FrameSpan) => `${file}\n${span.start}`;

/** Ask SyncTeX about a few points of `page`, best first, and return the first
 *  that lands inside a frame. Each source file is read at most once. */
async function findFrame(
  pdfPath: string,
  page: number,
  width: number,
  height: number,
  scope: string | null,
): Promise<{ file: string; span: FrameSpan } | null> {
  const texts = new Map<string, string | null>();
  for (const [fx, fy] of PROBE_POINTS) {
    const hit = await synctexEdit(pdfPath, page, fx * width, fy * height, scope);
    if (!hit) continue;
    if (!texts.has(hit.input)) {
      texts.set(hit.input, await readFileText(hit.input, scope).catch(() => null));
    }
    const text = texts.get(hit.input);
    if (text == null) continue;
    const span = frameAt(text, hit.line);
    if (span) return { file: hit.input, span };
  }
  return null;
}

export function DeckSlideTex({
  pdfPath,
  page,
  pageWidth,
  pageHeight,
  scope,
  mainTex,
  reloadKey,
  reachable,
  canCompile,
  drafts,
  beforeRebuild,
  onRebuilt,
}: DeckSlideTexProps) {
  const t = useT();
  const chordHint = useChordHint();
  /** A draft refused because its file changed: carried onto the frame the next
   *  lookup finds instead of being replaced by the file's new text. */
  const carryRef = useRef<string | null>(null);
  const [lookup, setLookup] = useState<Lookup>({ status: "looking" });
  const [draft, setDraftState] = useState("");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<Message>(null);
  const [lookupNonce, setLookupNonce] = useState(0);

  useEffect(() => {
    if (!pdfPath || page < 1 || !reachable) {
      setLookup({ status: "none" });
      return;
    }
    let cancelled = false;
    setLookup({ status: "looking" });
    void findFrame(pdfPath, page, pageWidth, pageHeight, scope).then((found) => {
      if (cancelled) return;
      if (!found) {
        setLookup({ status: "none" });
        return;
      }
      const key = draftKey(found.file, found.span);
      const carried = carryRef.current;
      carryRef.current = null;
      if (carried != null) drafts.set(key, { text: found.span.text, draft: carried });
      const kept = drafts.get(key);
      setDraftState(kept && kept.text === found.span.text ? kept.draft : frameDraft(found.span));
      setLookup({ status: "found", ...found });
    });
    return () => {
      cancelled = true;
    };
  }, [pdfPath, page, pageWidth, pageHeight, scope, reachable, reloadKey, lookupNonce, drafts]);

  // A message is about the slide it was said on.
  useEffect(() => setMessage(null), [page]);

  const found = lookup.status === "found" ? lookup : null;
  const dirty = !!found && draft !== frameDraft(found.span);

  const setDraft = useCallback(
    (value: string) => {
      setDraftState(value);
      if (!found) return;
      const key = draftKey(found.file, found.span);
      if (value === frameDraft(found.span)) drafts.delete(key);
      else drafts.set(key, { text: found.span.text, draft: value });
    },
    [found, drafts],
  );

  const save = useCallback(async () => {
    if (!found || saving) return;
    setSaving(true);
    setMessage(null);
    try {
      const fresh = await readFileText(found.file, scope);
      const next = replaceFrame(fresh, found.span, draft);
      if (next == null) {
        // Edited in its own tab meanwhile: keep the draft, find the frame again.
        setMessage({ tone: "error", text: t("deckSlideTex.changedOnDisk", { name: basename(found.file) }) });
        drafts.delete(draftKey(found.file, found.span));
        carryRef.current = draft;
        setLookupNonce((n) => n + 1);
        return;
      }
      if (next !== fresh) await writeFileBytes(found.file, new TextEncoder().encode(next), scope);
      drafts.delete(draftKey(found.file, found.span));
      const span = frameAt(next, found.span.line);
      if (span) setLookup({ status: "found", file: found.file, span });
      if (!canCompile) {
        setMessage({ tone: "ok", text: t("deckSlideTex.savedNoEngine") });
        return;
      }
      await beforeRebuild();
      const res = await invokeTrusted<TexCompileResult>("compile_tex", { path: mainTex });
      if (!res.success) {
        setMessage({
          tone: "error",
          text: t("deckSlideTex.compileFailed", { log: firstTexErrorLine(res.log) }),
        });
        return;
      }
      setMessage({ tone: "ok", text: t("deckSlideTex.rebuilt") });
      onRebuilt();
    } catch (e) {
      setMessage({ tone: "error", text: t(describeFileErrorKey(e)) });
    } finally {
      setSaving(false);
    }
  }, [found, saving, scope, draft, drafts, canCompile, beforeRebuild, mainTex, onRebuilt, t]);

  const revert = useCallback(() => {
    if (found) setDraft(frameDraft(found.span));
  }, [found, setDraft]);

  const caption = useMemo(
    () =>
      found
        ? t("deckSlideTex.where", {
            name: basename(found.file),
            from: found.span.line,
            to: found.span.endLine,
          })
        : "",
    [found, t],
  );

  return (
    <section className={`deck-slide-tex${found ? " has-source" : ""}`}>
      <div className="deck-inspector-head">
        {t("deckSlideTex.title")} <UntestedTag id="deckSlideTex.title" />
      </div>
      {lookup.status === "looking" ? (
        <p className="deck-inspector-empty">{t("deckSlideTex.looking")}</p>
      ) : !found ? (
        <p className="deck-inspector-empty">
          {!reachable ? t("deckSlideTex.unreachable") : pdfPath ? t("deckSlideTex.none") : t("deckSlideTex.noBase")}
        </p>
      ) : (
        <>
          <div className="deck-slide-tex-where" title={found.file}>
            {caption}
            {dirty && <span className="deck-slide-tex-dirty">{t("deckSlideTex.unsaved")}</span>}
          </div>
          <div className="deck-slide-tex-editor">
            <CodeEditor
              path={found.file}
              error={null}
              draft={draft}
              setDraft={setDraft}
              loaded
              save={() => void save()}
              wrap
            />
          </div>
          <div className="deck-slide-tex-actions">
            <button
              type="button"
              className="deck-inspector-btn"
              disabled={!dirty || saving}
              title={
                canCompile
                  ? chordHint(t("deckSlideTex.saveTitle"), { key: "s", ctrl: true })
                  : t("deckSlideTex.saveNoEngineTitle")
              }
              onClick={() => void save()}
            >
              {saving ? t("deckTexPanel.compiling") : t(canCompile ? "deckSlideTex.save" : "deckSlideTex.saveOnly")}
            </button>
            <button type="button" className="deck-inspector-btn" disabled={!dirty || saving} onClick={revert}>
              {t("deckSlideTex.revert")}
            </button>
            <button
              type="button"
              className="deck-inspector-btn"
              title={t("deckSlideTex.openTitle")}
              onClick={() => jumpToSource(found.file, found.span.line, 0, mainTex)}
            >
              {t("deckSlideTex.open")}
            </button>
          </div>
        </>
      )}
      {message && (
        <p className={`deck-slide-tex-msg${message.tone === "error" ? " error" : ""}`} role="status">
          {message.text}
        </p>
      )}
    </section>
  );
}
