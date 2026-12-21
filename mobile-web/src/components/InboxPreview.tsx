import { PdfFileCover } from "./PdfFileCover";
import { useState, type ReactNode } from "react";
import { CloseIcon } from "../glyphs";

import { useT } from "../../../src/lib/i18n";
import { isUntested } from "../../../src/lib/untested";
import { inboxFileUrl, isMedia, sentName, type OutboxFile, type ViewerScope } from "../api";
import { openingOutsideStrands } from "../platform";
import { modelFormatOf } from "../../../shared/model3d/formats";
import { formatBytes } from "../../../src/lib/formatBytes";
import { useTapHolds } from "../newTabDefault";

/** Picture tiles an album shows before the last one reads "+N" (as `OutboxPost`). */
const ALBUM_TILES = 4;
/** How far a lone picture may stray from square (as `OutboxPost`). */
const WIDEST = 2;
const TALLEST = 2 / 3;

/** A leaf's name without the `YYYYMMDD-HHMMSS-` stamps the inbox put in
 * front — for a file the desktop no longer describes. */
export function leafName(leaf: string): string {
  let rest = leaf;
  while (/^\d{8}-\d{6}-./u.test(rest)) rest = rest.slice(16);
  return rest;
}

/** The badge a file that is not a picture wears, by what its bytes are. */
export function fileBadge(kind: string): string {
  return kind === "application/pdf" ? "PDF" : kind.startsWith("text/") ? "≡" : isMedia(kind) ? "▶" : "↓";
}

/** Whether the viewer can show `file` (else it is a download): a picture, a
 * text, a PDF, a film or sound the phone's player plays, or a 3D model —
 * picked by its name, as `OutboxViewer` does (the host's MIME guess for an
 * `.stl` is `application/octet-stream` or worse). */
export const viewableFile = (file: OutboxFile) => file.kind.startsWith("image/") || file.kind.startsWith("text/") || file.kind === "application/pdf" || isMedia(file.kind) || modelFormatOf(file.name) !== null;

/** Whether a tap on `file`'s tile opens the viewer rather than downloading.
 * Every file does in the installed app on an iPhone or iPad: a download there
 * puts the bytes over the whole screen with no way back into the app, so the
 * viewer's Save or share… (the share sheet's Save to Files) keeps it instead. */
export const openableFile = (file: OutboxFile) => viewableFile(file) || openingOutsideStrands();

/** Where an album gets its bytes and what a tap on a file does. The phone's
 * is its HTTP route; the desktop Chat (`ReaderInbox`) reads the project's
 * folder itself, so its pictures may still be on their way (`picture` is
 * `null`), and a file its viewers cannot show is a plain card. */
export interface InboxSource {
  scope?: ViewerScope;
  /** Where `file`'s picture loads from; `null` while it is being fetched. */
  picture(file: OutboxFile): string | null;
  /** Whether a tap opens `file` in a viewer (`onOpen`). */
  openable(file: OutboxFile): boolean;
  /** Where a file that cannot be opened downloads from; none = a plain card. */
  download?(file: OutboxFile): string;
}

/** The phone's source: `tabId`'s inbox over the sidecar's route. */
export function phoneInboxSource(tabId: string): InboxSource {
  return {
    scope: { inbox: tabId },
    picture: (file) => inboxFileUrl(tabId, file.name),
    openable: openableFile,
    download: (file) => inboxFileUrl(tabId, file.name, true),
  };
}

/**
 * The files a prompt carried into the project inbox, drawn inside the
 * prompt's own bubble the way a messenger draws a picture with its caption —
 * the mirror of `OutboxPost` on the reader's side. Pictures make one album;
 * any other file is a slim card; a leaf the desktop has not described yet
 * holds a picture's place, and one the inbox no longer holds says so.
 *
 * A tap opens the file in the viewer (`onOpen`), or downloads bytes the
 * phone cannot show; a hold on one file calls `onHold` (the phone chat's
 * Save / Share / Delete menu). The desktop Chat draws the same album from its
 * own `source`, with its own untested pill (`tag`), and no hold.
 */
export function InboxAlbum({ tabId, source, tag, leaves, files, onOpen, onHold, onSettle }: {
  /** The phone's tab (names the route); not needed with a `source`. */
  tabId?: string;
  source?: InboxSource;
  /** What stands in for the phone's "Untested" note. */
  tag?: ReactNode;
  leaves: readonly string[];
  /** What the desktop said per leaf; absent = not answered yet. */
  files: ReadonlyMap<string, OutboxFile | null>;
  onOpen: (file: OutboxFile) => void;
  onHold?: (file: OutboxFile) => void;
  onSettle?: () => void;
}) {
  const t = useT();
  const from = source ?? phoneInboxSource(tabId ?? "");
  const press = useTapHolds();
  /** A card's tap opens (a download link follows itself); with `onHold` a
   * hold asks what to do with that one file. */
  const tapOf = (file: OutboxFile, opens: boolean) => onHold
    ? press(() => { if (opens) onOpen(file); }, () => onHold(file))
    : opens ? { onClick: () => onOpen(file) } : {};
  const [ratio, setRatio] = useState(4 / 3);
  const pictures: Array<{ leaf: string; file: OutboxFile | undefined }> = [];
  const others: Array<{ leaf: string; file: OutboxFile | null }> = [];
  for (const leaf of leaves) {
    const file = files.get(leaf);
    if (file === undefined || file?.kind.startsWith("image/")) pictures.push({ leaf, file });
    else others.push({ leaf, file });
  }
  const tiles = pictures.slice(0, ALBUM_TILES);
  const more = pictures.length - tiles.length;
  const settle = (image: HTMLImageElement) => {
    if (tiles.length !== 1 || !image.naturalWidth || !image.naturalHeight) return;
    setRatio(Math.min(WIDEST, Math.max(TALLEST, image.naturalWidth / image.naturalHeight)));
    requestAnimationFrame(() => onSettle?.());
  };
  return <div className="inbox-album" role="group" aria-label={t("mobile.inbox.album", { count: leaves.length })}>
    {tiles.length > 0 && <div className={`outbox-post-album tiles-${tiles.length}`} style={tiles.length === 1 ? { aspectRatio: String(ratio) } : undefined}>
      {tiles.map(({ leaf, file }, i) => {
        const url = file ? from.picture(file) : null;
        return file && url
          ? <button key={leaf} type="button" className="outbox-post-picture" {...tapOf(file, true)} aria-label={t("mobile.outbox.open", { name: sentName(file) })} title={sentName(file)}>
              <img src={url} alt="" loading="lazy" decoding="async" onLoad={(event) => settle(event.currentTarget)} />
              {more > 0 && i === tiles.length - 1 && <span className="outbox-post-more" aria-hidden="true">+{more}</span>}
            </button>
          : <span key={leaf} className="outbox-post-picture pending" aria-label={leafName(leaf)} />;
      })}
    </div>}
    {others.map(({ leaf, file }) => {
      if (!file) {
        return <span key={leaf} className="outbox-post-file gone">
          <span aria-hidden="true">✕</span>
          <strong>{leafName(leaf)}</strong>
          <small>{t("mobile.inbox.gone")}</small>
        </span>;
      }
      const card = <>
        {file.kind === "application/pdf" && from.scope ? <PdfFileCover scope={from.scope} file={file} /> : <span aria-hidden="true">{fileBadge(file.kind)}</span>}
        <strong>{sentName(file)}</strong>
        <small>{formatBytes(file.size)}</small>
      </>;
      const label = t("mobile.outbox.open", { name: sentName(file) });
      if (from.openable(file)) return <button key={leaf} type="button" className="outbox-post-file" {...tapOf(file, true)} aria-label={label} title={sentName(file)}>{card}</button>;
      return from.download
        ? <a key={leaf} className="outbox-post-file" href={from.download(file)} download={sentName(file)} {...tapOf(file, false)} aria-label={label}>{card}</a>
        : <span key={leaf} className="outbox-post-file" title={sentName(file)}>{card}</span>;
    })}
    {tag !== undefined ? tag : isUntested("mobile.chat.inboxPreviews") && <small className="inbox-album-untested">{t("mobile.outbox.untested")}</small>}
  </div>;
}

/**
 * One file beside the composer, as a thumbnail: the picture itself (the
 * phone's own copy while it travels, then the inbox's), else its badge and
 * name. A file still on its way is dimmed; a landed one carries ✕, and a
 * hold on it (`onView`) opens it in the viewer before it goes out. The press
 * keeps the draft's focus, so the keyboard stays up.
 */
export function ComposerThumb({ name, picture, kind, sending, onRemove, removeLabel, onView, viewLabel }: {
  name: string;
  /** Where the picture loads from, when it is one. */
  picture?: string;
  /** The bytes' type, once the desktop described them. */
  kind?: string;
  sending: boolean;
  onRemove?: () => void;
  removeLabel: string;
  /** Opens the landed file in the viewer, on a hold. */
  onView?: () => void;
  viewLabel?: string;
}) {
  const [broken, setBroken] = useState(false);
  const press = useTapHolds();
  const hold = onView ? press(() => {}, onView) : undefined;
  return <div className={`composer-thumb${sending ? " sending" : ""}`} title={name} aria-busy={sending || undefined}>
    {picture && !broken
      ? <img src={picture} alt={name} decoding="async" onError={() => setBroken(true)} />
      : <span className="composer-thumb-file"><b aria-hidden="true">{kind ? fileBadge(kind) : "↓"}</b><small>{name}</small></span>}
    {sending && <span className="composer-thumb-progress" aria-hidden="true" />}
    {hold && <button type="button" className="composer-thumb-view" {...hold}
      onPointerDown={(event) => { event.preventDefault(); hold.onPointerDown(event); }}
      aria-label={viewLabel} title={viewLabel} />}
    {onRemove && <button type="button" className="composer-thumb-remove" onPointerDown={(event) => event.preventDefault()} onClick={onRemove} aria-label={removeLabel} title={removeLabel}><CloseIcon size="1em" /></button>}
  </div>;
}
