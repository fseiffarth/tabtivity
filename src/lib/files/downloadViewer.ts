import { internalViewerFor, type FileEntry, type InternalViewer } from "../viewers/fileUtils";

/**
 * The viewers a file in a Downloads folder opens in from the Downloads
 * section: the look-only ones that read the file's bytes through
 * `read_file_bytes` / `file_mtime` / `file_size`, which serve a desktop
 * window a file directly in a Downloads folder (`fs_confine::open_download`).
 * An editor (text, markdown, TeX) would offer a save that is refused there,
 * and the other viewers read through commands that stay inside the project,
 * so those types still go to the OS after its ask.
 */
const DOWNLOAD_VIEWERS: ReadonlySet<InternalViewer> = new Set(["pdf", "image", "gif"]);

/** The in-app viewer a download opens in, or null for the OS's app. */
export function downloadViewerFor(
  entry: FileEntry,
  disabled?: ReadonlySet<InternalViewer>,
): InternalViewer | null {
  if (entry.is_dir) return null;
  const viewer = internalViewerFor(entry, disabled);
  return viewer && DOWNLOAD_VIEWERS.has(viewer) ? viewer : null;
}
