import { forPlatformKeys } from "../../lib/shortcuts/shortcuts";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { readFileBytes } from "../../lib/files/fileAccess";
import { useT } from "../../lib/i18n";
import type { FileEntry } from "../../lib/viewers/fileUtils";
import { UntestedTag } from "../common/UntestedTag";

/** A hovered path link (`lib/terminal/pathLinks`): the viewport point the hint
 *  sits above, and what a click opens there. */
export interface PathLinkHover {
  left: number;
  top: number;
  name: string;
  line?: number;
  isDir: boolean;
  /** A file no in-app viewer shows: a click shows it in the chat's Files tab. */
  viewless?: boolean;
  /** Ctrl+click shows it in the side panel's file tree (`sidePanelRevealOf`). */
  sidePanel?: boolean;
  /** A picture file: drawn small above the words (`hintPictureOf`). */
  picture?: HintPicture;
}

/** A picture a hint shows: where its bytes are read and what they are. */
export interface HintPicture {
  path: string;
  projectId: string | null;
  kind: string;
}

/** The largest picture a hint reads (the Chat's answer pictures' ceiling). */
const MAX_HINT_PICTURE = 24 * 1024 * 1024;
/** How long the pointer rests on a link before its picture is read, so a
 *  pointer crossing the screen reads nothing. */
const PICTURE_DELAY_MS = 150;
/** Room above the pointer a hint with a picture needs; with less it hangs below. */
const PICTURE_ROOM_PX = 220;

const PICTURE_KINDS: Record<string, string> = {
  ".png": "image/png", ".apng": "image/apng", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".jfif": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".bmp": "image/bmp",
  ".ico": "image/x-icon", ".avif": "image/avif",
};

/** The picture a hovered link's hint draws: a raster image file the webview
 *  shows (a phone's inbox picture, an agent's plot), at most
 *  `MAX_HINT_PICTURE`; `projectId` routes the read (null outside a local
 *  project). Anything else draws no picture. */
export function hintPictureOf(entry: FileEntry, projectId: string | null): HintPicture | undefined {
  if (entry.is_dir || entry.size > MAX_HINT_PICTURE) return undefined;
  const ext = (entry.extension ?? /\.[^./\\]+$/u.exec(entry.name)?.[0] ?? "").toLowerCase();
  const normalized = ext.startsWith(".") ? ext : `.${ext}`;
  const kind = PICTURE_KINDS[normalized];
  return kind ? { path: entry.path, projectId, kind } : undefined;
}

/** The object URL of `picture`, read once the pointer rested on its link and
 *  revoked when the hint moves on or closes. */
function useHintPicture(picture: HintPicture | undefined): string | null {
  const [shown, setShown] = useState<{ path: string; url: string } | null>(null);
  const path = picture?.path;
  const projectId = picture?.projectId ?? null;
  const kind = picture?.kind;
  useEffect(() => {
    if (!path) return;
    let gone = false;
    let made: string | null = null;
    const timer = setTimeout(() => {
      void readFileBytes(path, projectId)
        .then((bytes) => {
          if (gone) return;
          made = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: kind }));
          setShown({ path, url: made });
        })
        .catch(() => {
          /* unreadable: the hint keeps its words alone */
        });
    }, PICTURE_DELAY_MS);
    return () => {
      gone = true;
      clearTimeout(timer);
      if (made) URL.revokeObjectURL(made);
      // Never hand the next hover of this same path a revoked URL.
      setShown(null);
    };
  }, [path, projectId, kind]);
  return shown && shown.path === path ? shown.url : null;
}

/**
 * The hint over a hovered path link, terminal and chat alike: what it names and
 * that a click opens it in a tab (Ctrl+click: in the side panel's file tree, or
 * where that panel cannot show it, a new subwindow). The editor's file-link hint (#49,
 * `.link-open-hint`), portaled to the body above every pane overlay so neither
 * the xterm canvas nor the chat's scroller clips it.
 */
export function PathLinkHint({ hover }: { hover: PathLinkHover | null }) {
  const t = useT();
  const picture = useHintPicture(hover?.picture);
  if (!hover) return null;
  const action = hover.viewless
    ? t("terminal.pathLink.showInFiles")
    : hover.isDir
    ? t("terminal.pathLink.openFolder")
    : hover.line
      ? t("terminal.pathLink.openLine", { line: hover.line })
      : t("terminal.pathLink.open");
  const below = !!picture && hover.top < PICTURE_ROOM_PX;
  return createPortal(
    <div
      className={below ? "link-open-hint below" : "link-open-hint"}
      role="tooltip"
      style={{ left: hover.left, top: below ? hover.top + 24 : hover.top, zIndex: "var(--z-tooltip)" }}
    >
      {picture && (
        <span className="link-open-hint-picture">
          <img src={picture} alt="" draggable={false} />
          <UntestedTag id="terminal.pathLink.picture" />
        </span>
      )}
      {hover.name} · {action}
      <UntestedTag id="terminal.pathLink.open" />
      {hover.viewless && <UntestedTag id="terminal.reader.viewlessFiles" />}
      {hover.sidePanel ? (
        <>
          <br />
          {forPlatformKeys(t("terminal.pathLink.sidePanel"))}
          <UntestedTag id="terminal.pathLink.sidePanel" />
        </>
      ) : !hover.isDir && !hover.viewless && (
        <>
          <br />
          {forPlatformKeys(t("terminal.pathLink.newSubwindow"))}
          <UntestedTag id="terminal.pathLink.newSubwindow" />
        </>
      )}
    </div>,
    document.body,
  );
}
