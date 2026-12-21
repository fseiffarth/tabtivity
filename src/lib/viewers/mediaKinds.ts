/**
 * Which file extensions are video. Shared by the media viewer (`<video>` vs
 * `<audio>`) and the deck, where an interstitial's `src` extension decides
 * whether it is a GIF or a video. Pure: no DOM, no Tauri.
 */

/** Lowercased video extension (no dot) → MIME type for a Blob. */
export const VIDEO_MIME_BY_EXT: Record<string, string> = {
  mp4: "video/mp4",
  m4v: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  mkv: "video/x-matroska",
  ogv: "video/ogg",
};

/** Extensions that should render in a `<video>` element. */
export const VIDEO_EXTS: ReadonlySet<string> = new Set(Object.keys(VIDEO_MIME_BY_EXT));

/** Lowercased extension (no dot) of a path's last segment, or `""`. */
export function extOfPath(path: string): string {
  const name = path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
  const dot = name.lastIndexOf(".");
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : "";
}

/** True when `path` names a video by its extension. */
export function isVideoPath(path: string): boolean {
  return VIDEO_EXTS.has(extOfPath(path));
}
