/**
 * Loading a deck's *heavy* parts — placed images and interstitial GIFs.
 *
 * Extracted from `DeckView` when the dual-window presenter landed: the audience
 * window is a separate webview with its own heap, so it cannot be handed the
 * editor's blob URLs or decoded frames — it must load them itself. Two copies of
 * this would be two chances to leak, since both halves own resources the GC
 * cannot reclaim (an object URL and an `ImageBitmap`), so there is one.
 *
 * Both hooks own their resources for the lifetime of the mount and release what
 * leaves the deck as it leaves, plus everything at unmount.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { readFileBytes } from "../../../lib/files/fileAccess";
import { normalizePath } from "../../../lib/paths";
import { stripDeckSuffix } from "../../../lib/viewers/fileUtils";
import { type Deck, type Interstitial, isVideoInterstitial } from "../../../lib/viewers/deck/model";
import { VIDEO_MIME_BY_EXT, extOfPath } from "../../../lib/viewers/mediaKinds";
import { type DecodedGif, captureVideoFrame, decodeInterstitial, posterOf } from "./gifPlayback";

/** The directory part of a path, `""` for a bare filename. */
export function dirOf(p: string): string {
  const i = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  return i >= 0 ? p.slice(0, i) : "";
}

/** Resolve a deck-relative asset path against the sidecar's own directory.
 *
 *  A `.`/`..` segment is folded away: `deckRelative` stores a figure beside or
 *  above the deck as `../figures/x.png` (V #108), and the backend's file
 *  commands refuse any path that still holds a `..` (threat recheck gap 22). */
export function resolveRel(dir: string, rel: string): string {
  const joined = /^([a-zA-Z]:[\\/]|\/)/.test(rel) ? rel : dir ? `${dir}/${rel}` : rel;
  return /(^|[\\/])\.\.?([\\/]|$)/.test(joined) ? normalizePath(joined) : joined;
}

/** The per-deck folder a TeX-figure object's source/PDF/PNG live in, beside the
 *  sidecar — kept out of the main `.tex`'s own directory so a figure's build
 *  artifacts (`.aux`/`.log`) never clutter the deck's own folder listing. */
export function texFigureDir(deckPath: string): string {
  return `${stripDeckSuffix(deckPath)}.tex-figures`;
}

/** `rel` as an absolute path when it names a file directly in the deck's own
 *  figure folder (`<deck>.tex-figures/<name><ext>`), else null. */
function figureFile(deckPath: string, rel: string, ext: string): string | null {
  const parts = rel.split(/[\\/]/);
  if (parts.length !== 2) return null;
  const [folder, name] = parts;
  const dir = texFigureDir(deckPath);
  const own = dir.slice(Math.max(dir.lastIndexOf("/"), dir.lastIndexOf("\\")) + 1);
  if (folder !== own) return null;
  // A plain name: not empty, not `.`/`..`, no drive or stream colon, no
  // control character, no `~` (a Windows 8.3 alias such as `EVIL~1.PNG`
  // names another file in the folder), and more than the bare extension.
  if (name === "." || name === ".." || [...name].some((c) => c === ":" || c === "~" || c.charCodeAt(0) < 0x20)) {
    return null;
  }
  if (name.length <= ext.length || !name.toLowerCase().endsWith(ext)) return null;
  return `${dir}/${name}`;
}

/**
 * Where the deck may write a TeX figure's PNG, or null when it may not
 * (decision D3, threat recheck gap 23).
 *
 * The deck re-rasters a figure with no click (the figure poll) and on
 * Recompile, so whatever the deck JSON says its `src` is gets overwritten — and
 * that JSON may come from anyone who can write the project. Only a `.png`
 * directly in the deck's own figure folder is written: a relative `src` with
 * no `..`, no absolute path, no other folder and no nesting. Anything else is
 * read as an image (picked figures above the deck are legitimate) but never
 * written.
 */
export function figureTarget(deckPath: string, src: string): string | null {
  return figureFile(deckPath, src, ".png");
}

/**
 * Where the deck keeps a video interstitial's poster still, or null when the
 * id would not make a plain file name: `<deck>.tex-figures/<id>-poster.png`,
 * under `figureFile`'s validation like a TeX figure's PNG (the id comes from
 * the deck JSON, which anyone who can write the project may have written).
 *
 * Written only when the author picks or changes the poster, never on load; read
 * when the video will not play, so the room sees the author's still instead of
 * a blank, and by the PDF export when it cannot decode the clip itself.
 */
export function posterTarget(deckPath: string, id: string): string | null {
  if (!id) return null;
  const dir = texFigureDir(deckPath);
  const own = dir.slice(Math.max(dir.lastIndexOf("/"), dir.lastIndexOf("\\")) + 1);
  return figureFile(deckPath, `${own}/${id}-poster.png`, ".png");
}

/** The `.tex` a TeX figure may compile, by the same rule as `figureTarget`:
 *  a compile writes its `.pdf`/`.aux`/`.log` beside the source. */
export function figureSource(deckPath: string, texSrc: string): string | null {
  return figureFile(deckPath, texSrc, ".tex");
}

/** Every interstitial in the deck, in slide order. */
export function interstitialsOf(deck: Deck | null): Interstitial[] {
  return (deck?.slides ?? [])
    .map((s) => s.after)
    .filter((a): a is Interstitial => a != null);
}

/**
 * Blob URLs for every image object's bytes, keyed by the deck-relative `src`.
 *
 * A missing image resolves to no entry — `DeckObjectView` draws its own
 * placeholder, which is more useful mid-talk than an error banner over an
 * otherwise fine slide.
 *
 * Returns a `refresh(src)` alongside the map: a TeX-figure object's PNG is
 * overwritten **at the same path** every time its source recompiles, so the
 * ordinary "fetch only what's missing" effect below would never notice the new
 * bytes. The editor calls `refresh` right after it rewrites such a file to evict
 * the stale blob URL and force a re-fetch.
 */
export function useDeckImages(deck: Deck | null, path: string, scope: string | null) {
  const [assets, setAssets] = useState<Map<string, string>>(new Map());

  const refresh = useCallback((src: string) => {
    setAssets((cur) => {
      const url = cur.get(src);
      if (!url) return cur;
      URL.revokeObjectURL(url);
      const next = new Map(cur);
      next.delete(src);
      return next;
    });
  }, []);

  const wantedSrcs = useMemo(() => {
    const out = new Set<string>();
    for (const s of deck?.slides ?? []) {
      for (const o of s.objects) if (o.kind === "image") out.add(o.src);
    }
    return out;
  }, [deck]);

  useEffect(() => {
    let live = true;
    const dir = dirOf(path);
    const missing = [...wantedSrcs].filter((s) => !assets.has(s));
    if (missing.length === 0) return;
    void (async () => {
      const added = new Map<string, string>();
      for (const rel of missing) {
        try {
          const bytes = await readFileBytes(resolveRel(dir, rel), scope);
          added.set(rel, URL.createObjectURL(new Blob([new Uint8Array(bytes)])));
        } catch {
          /* placeholder, see above */
        }
      }
      if (!live) {
        added.forEach((url) => URL.revokeObjectURL(url));
        return;
      }
      if (added.size) setAssets((cur) => new Map([...cur, ...added]));
    })();
    return () => {
      live = false;
    };
  }, [wantedSrcs, assets, path, scope]);

  useEffect(() => {
    // Drop URLs for images no longer anywhere in the deck.
    const stale = [...assets.keys()].filter((k) => !wantedSrcs.has(k));
    if (stale.length === 0) return;
    setAssets((cur) => {
      const next = new Map(cur);
      for (const k of stale) {
        URL.revokeObjectURL(next.get(k)!);
        next.delete(k);
      }
      return next;
    });
  }, [wantedSrcs, assets]);

  // Unmount: revoke whatever is left. Its own effect with an empty dep list so it
  // fires once, at teardown, rather than on every asset change.
  const assetsRef = useRef(assets);
  assetsRef.current = assets;
  useEffect(
    () => () => {
      assetsRef.current.forEach((url) => URL.revokeObjectURL(url));
    },
    [],
  );

  return { assets, refresh };
}

/**
 * The GIF interstitials a window currently holds, ready to play, keyed by
 * `gifKey` (id AND source: replacing a clip's file reuses its id, and keying by
 * id alone kept playing the old clip, TODO V #110).
 *
 * `wanted` is the clips to hold NOW (`present.gifWindow`: the one being played
 * and its neighbours; ▶ Play's clips in the editor), like `useDeckVideos`. A
 * held clip is its file's bytes and a summary (`decodeInterstitial`); frames
 * are decoded only while it plays, so a long clip costs its file, not its
 * frames.
 *
 * A file that cannot be read or is not a playable GIF lands in `failed` (the
 * view shows the clip's name instead of loading forever) and is not retried
 * while it stays wanted; leaving the window forgets it.
 */
export function useDeckGifs(wanted: readonly Interstitial[], path: string, scope: string | null) {
  const [gifs, setGifs] = useState<ReadonlyMap<string, DecodedGif>>(new Map());
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());
  /** Reads under way, so an effect re-run does not start a second one. */
  const loading = useRef<Set<string>>(new Set());
  const gifsRef = useRef(gifs);
  gifsRef.current = gifs;
  const alive = useRef(true);
  /** The keys wanted by the latest render, for reads still in flight. */
  const latestKeys = useRef<Set<string>>(new Set());
  const clips = wanted.filter((a) => !isVideoInterstitial(a));
  latestKeys.current = new Set(clips.map(gifKey));

  const wantedKey = clips.map(gifKey).join("\n");
  useEffect(() => {
    const keys = new Set(clips.map(gifKey));
    const stale = [...gifsRef.current.keys()].filter((k) => !keys.has(k));
    if (stale.length > 0) {
      const next = new Map(gifsRef.current);
      for (const k of stale) next.delete(k);
      gifsRef.current = next;
      setGifs(next);
    }
    setFailed((cur) => {
      const kept = [...cur].filter((k) => keys.has(k));
      return kept.length === cur.size ? cur : new Set(kept);
    });

    const dir = dirOf(path);
    for (const a of clips) {
      const key = gifKey(a);
      if (gifsRef.current.has(key) || loading.current.has(key)) continue;
      loading.current.add(key);
      void (async () => {
        try {
          const bytes = await readFileBytes(resolveRel(dir, a.src), scope);
          const gif = await decodeInterstitial(new Uint8Array(bytes));
          if (!alive.current || !latestKeys.current.has(key)) return;
          gifsRef.current = new Map(gifsRef.current).set(key, gif);
          setGifs(gifsRef.current);
        } catch {
          if (alive.current && latestKeys.current.has(key)) setFailed((cur) => new Set(cur).add(key));
        } finally {
          loading.current.delete(key);
        }
      })();
    }
    // `wantedKey` stands for `clips`: its identity changes every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantedKey, path, scope]);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  return { gifs, failed };
}

/**
 * The poster frame of a GIF interstitial for the PDF export, as PNG bytes:
 * from `held` when the editor holds the clip, else read for this call and let
 * go. Null when the file cannot be read or played (the exporter then warns).
 */
export async function exportGifPoster(
  clip: Interstitial,
  deckPath: string,
  scope: string | null,
  held?: DecodedGif,
): Promise<Uint8Array | null> {
  try {
    const gif = held ?? (await decodeInterstitial(new Uint8Array(await readFileBytes(resolveRel(dirOf(deckPath), clip.src), scope))));
    return await posterOf(clip, { gif });
  } catch {
    return null;
  }
}

/**
 * Blob URLs of the video interstitials a window currently holds, keyed like
 * `useDeckGifs` (`gifKey`: id AND source, so a replaced clip loads afresh).
 *
 * `wanted` is the clips to hold NOW (`present.videoWindow`: the one being
 * played and its neighbours), not every clip in the deck: a video is its whole
 * file in memory (the media viewer's way, up to the 256 MiB read cap), and each
 * window holds its own copy, so a clip is loaded when its stop is one away and
 * freed when it is further. The editor passes only what it is showing.
 *
 * A read that fails is remembered in `failed` (the view then shows the poster
 * card) and not retried while the clip stays wanted; leaving the window forgets
 * it, so coming back to the clip is another try (a file restored mid-talk).
 */
export function useDeckVideos(wanted: readonly Interstitial[], path: string, scope: string | null) {
  const [urls, setUrls] = useState<ReadonlyMap<string, string>>(new Map());
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());
  /** Reads under way, so an effect re-run does not start a second one. */
  const loading = useRef<Set<string>>(new Set());
  const urlsRef = useRef(urls);
  urlsRef.current = urls;
  /** Bumped at unmount: a read that lands after it revokes its own URL. */
  const alive = useRef(true);

  /** The keys wanted by the latest render, for reads still in flight. */
  const latestKeys = useRef<Set<string>>(new Set());
  latestKeys.current = new Set(wanted.map(gifKey));

  const wantedKey = wanted.map(gifKey).join("\n");
  useEffect(() => {
    const keys = new Set(wanted.map(gifKey));
    // Free what left the window; forget failures along with it.
    const stale = [...urlsRef.current.keys()].filter((k) => !keys.has(k));
    if (stale.length > 0) {
      const next = new Map(urlsRef.current);
      for (const k of stale) {
        URL.revokeObjectURL(next.get(k)!);
        next.delete(k);
      }
      // The ref drops them now, not at the next render: a read landing in
      // between builds on the ref, and would put the revoked URLs back.
      urlsRef.current = next;
      setUrls(next);
    }
    setFailed((cur) => {
      const kept = [...cur].filter((k) => keys.has(k));
      return kept.length === cur.size ? cur : new Set(kept);
    });

    const dir = dirOf(path);
    for (const a of wanted) {
      const key = gifKey(a);
      if (urlsRef.current.has(key) || loading.current.has(key)) continue;
      loading.current.add(key);
      void (async () => {
        try {
          const bytes = await readFileBytes(resolveRel(dir, a.src), scope);
          const type = VIDEO_MIME_BY_EXT[extOfPath(a.src)] ?? "";
          const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], type ? { type } : undefined));
          // Left the window (or the window is gone) while the read ran.
          if (!alive.current || !latestKeys.current.has(key)) {
            URL.revokeObjectURL(url);
            return;
          }
          urlsRef.current = new Map(urlsRef.current).set(key, url);
          setUrls(urlsRef.current);
        } catch {
          if (alive.current && latestKeys.current.has(key)) setFailed((cur) => new Set(cur).add(key));
        } finally {
          loading.current.delete(key);
        }
      })();
    }
    // `wantedKey` stands for `wanted`: its identity changes every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantedKey, path, scope]);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      urlsRef.current.forEach((url) => URL.revokeObjectURL(url));
    };
  }, []);

  return { videos: urls, failed };
}

/**
 * A blob URL of the saved poster still of `clip` (`posterTarget`), or null while
 * it loads, when there is none, or when `clip` is null (nothing needs it). Read
 * only on demand: the card shown for a video that cannot play.
 */
export function useVideoPosterStill(
  deckPath: string,
  scope: string | null,
  clip: Pick<Interstitial, "id"> | null,
): string | null {
  const [url, setUrl] = useState<string | null>(null);
  const id = clip?.id ?? null;
  useEffect(() => {
    const target = id != null ? posterTarget(deckPath, id) : null;
    if (!target) {
      setUrl(null);
      return;
    }
    let live = true;
    let made: string | null = null;
    readFileBytes(target, scope)
      .then((bytes) => {
        if (!live) return;
        made = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: "image/png" }));
        setUrl(made);
      })
      .catch(() => {
        // No saved poster: the card shows the file's name instead.
        if (live) setUrl(null);
      });
    return () => {
      live = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [deckPath, scope, id]);
  return url;
}

/**
 * The poster still of a video interstitial for the PDF export: the frame at
 * `poster` ms decoded from the clip itself (the editor's copy when it holds
 * one, else read for this call and released at once), and when the webview
 * cannot decode it, the PNG saved in the deck's folder when the author picked
 * the poster. Null when neither exists (the exporter then warns).
 */
export async function exportVideoPoster(
  clip: Interstitial,
  deckPath: string,
  scope: string | null,
  heldUrl?: string,
  capture: typeof captureVideoFrame = captureVideoFrame,
): Promise<Uint8Array | null> {
  let made: string | null = null;
  try {
    let url = heldUrl;
    if (!url) {
      const bytes = await readFileBytes(resolveRel(dirOf(deckPath), clip.src), scope);
      const type = VIDEO_MIME_BY_EXT[extOfPath(clip.src)] ?? "";
      made = URL.createObjectURL(new Blob([new Uint8Array(bytes)], type ? { type } : undefined));
      url = made;
    }
    const png = await capture(url, clip.poster);
    if (png) return png;
  } catch {
    /* fall through to the saved still */
  } finally {
    if (made) URL.revokeObjectURL(made);
  }
  const saved = posterTarget(deckPath, clip.id);
  if (!saved) return null;
  try {
    return new Uint8Array(await readFileBytes(saved, scope));
  } catch {
    return null;
  }
}

/**
 * Whether the webview knows the video's container at all (`canPlayType` says
 * something for its MIME). A cheap preflight for the editor's can't-play mark:
 * it cannot see a missing codec inside a known container, which only a real
 * attempt shows (`DeckView`'s observed failures).
 */
export function videoContainerPlayable(src: string): boolean {
  const mime = VIDEO_MIME_BY_EXT[extOfPath(src)];
  if (!mime || typeof document === "undefined") return false;
  return document.createElement("video").canPlayType(mime) !== "";
}

/** The `useDeckGifs` cache key for an interstitial — see the hook's own note on
 *  why the source path is part of it. */
export function gifKey(a: Pick<Interstitial, "id" | "src">): string {
  return `${a.id}:${a.src}`;
}
