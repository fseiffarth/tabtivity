import { invoke } from "@tauri-apps/api/core";
import { currentPlatform, shellQuote } from "./pythonRun";
import type { TranslationKey } from "../i18n";
import { parseDroppedFiles, type DroppedFile } from "../files/droppedFiles";
import { isServerClient } from "../transport/linkState";
import { pngBytes, toBase64 } from "../transport/browserClipboard";

/**
 * Files dropped from the OS file manager onto a terminal tab
 * (`TerminalView`). The backend (`pty_drop_files`) answers per tab: an agent
 * tab gets each file copied into its folder's inbox — the drop box the phone's
 * files land in, the one place a fenced or containerized agent can read — and
 * types `@<reference>`, as the phone's composer does; a local shell gets the
 * path itself, quoted, as a native terminal would type it. A remote tab gets the path of
 * a private temporary copy on its SSH host.
 *
 * With the Reader open, the text goes into its composer instead of the
 * terminal (`onReaderInsert`), so a drop lands where the user is typing.
 *
 * An image pasted from the clipboard (`pasteClipboardImage`) arrives the same
 * way, written as a PNG by the backend.
 *
 * The browser desktop client has no paths for a device's files, so a drop
 * delivers nothing there; a picture pasted into a box comes with its bytes
 * and is uploaded (`pty_paste_image`).
 */

interface PtyDropped {
  items: string[];
  error: string | null;
}

/** What a drop says when it could not deliver every file. */
const DROP_ERRORS: Record<string, TranslationKey> = {
  remote_tab: "terminal.drop.remote",
  file_too_large: "terminal.drop.tooLarge",
  inbox_full: "terminal.drop.inboxFull",
  not_a_file: "terminal.drop.notAFile",
  not_found: "terminal.drop.notFound",
  local_models_only: "terminal.drop.localModelsOnly",
};

export function dropErrorKey(code: string): TranslationKey {
  return DROP_ERRORS[code] ?? "terminal.drop.failed";
}

/** The text a drop types: each item followed by a space, so the next word or
 *  file does not run into it. */
export function dropText(items: readonly string[], agent: boolean): string {
  const platform = currentPlatform();
  return items.map((item) => (agent ? `@${item} ` : `${shellQuote(item, platform)} `)).join("");
}

/** Hand the dropped files to the backend — an inferred path with the size it
 *  must have (`parseDroppedFiles`); `text` is what to type (empty when nothing
 *  made it), `error` the translation key of why a file did not. */
export async function deliverDrop(
  ptyId: string,
  files: readonly DroppedFile[],
  agent: boolean,
): Promise<{ text: string; error: TranslationKey | null }> {
  // `pty_drop_files` reads this machine's disk; the dropped paths are not on it.
  if (isServerClient()) return { text: "", error: "terminal.drop.browser" };
  try {
    const dropped = await invoke<PtyDropped>("pty_drop_files", {
      id: ptyId,
      paths: files.map((f) => f.path),
      agent,
      sizes: files.map((f) => f.size),
    });
    return {
      text: dropText(dropped.items, agent),
      error: dropped.error ? dropErrorKey(dropped.error) : null,
    };
  } catch (err) {
    return { text: "", error: dropErrorKey(String(err)) };
  }
}

/** What an image paste says when the clipboard's image could not be handed
 *  over. `no_clipboard_image` says nothing: the clipboard held no image. */
const PASTE_ERRORS: Record<string, TranslationKey> = {
  remote_tab: "terminal.paste.imageRemote",
  inbox_full: "terminal.paste.imageInboxFull",
  file_too_large: "terminal.drop.tooLarge",
};

/** Paste the OS clipboard's image into tab `ptyId`, for a paste that found no
 *  text on the clipboard (`pty_paste_clipboard_image`): an agent gets it as a
 *  PNG in its folder's inbox, typed as `@<reference>` like a dropped file, a
 *  shell the quoted path of a copy outside the project. `text` is empty when
 *  there was no image or it could not be stored, `error` the translation key
 *  of why in the latter case. */
export async function pasteClipboardImage(
  ptyId: string,
  agent: boolean,
): Promise<{ text: string; error: TranslationKey | null }> {
  try {
    const item = await invoke<string>("pty_paste_clipboard_image", { id: ptyId, agent });
    return { text: dropText([item], agent), error: null };
  } catch (err) {
    const code = String(err);
    if (code === "no_clipboard_image") return { text: "", error: null };
    return { text: "", error: PASTE_ERRORS[code] ?? "terminal.paste.imageFailed" };
  }
}

/** The pictures a browser paste carries as files, uploaded one by one. */
async function uploadPastedImages(
  ptyId: string,
  files: readonly File[],
): Promise<{ text: string; error: TranslationKey | null }> {
  const items: string[] = [];
  for (const file of files) {
    try {
      const png = file.type.startsWith("image/") ? await pngBytes(file) : null;
      if (!png) return { text: items.length ? dropText(items, true) : "", error: "terminal.drop.browser" };
      items.push(await invoke<string>("pty_paste_image", { id: ptyId, agent: true, content: toBase64(png) }));
    } catch (err) {
      return { text: dropText(items, true), error: PASTE_ERRORS[String(err)] ?? "terminal.paste.imageFailed" };
    }
  }
  return { text: dropText(items, true), error: null };
}

/** A paste into a box that types for agent tab `ptyId` — the Reader's
 *  composer, its answer field under a question's "Type something." row, the
 *  steering prompt. Files copied in the file manager go to the tab folder's
 *  inbox (`deliverDrop`); with no text on the clipboard, its image goes there
 *  as a PNG (`pasteClipboardImage`). Either way `done` gets the `@<reference>`
 *  text to put at the caret (empty when nothing made it), the translation key
 *  of why something did not, and whether it was a pasted image. A text paste
 *  is left alone: returns false and the box takes it as it always did. */
export function pasteIntoAgentBox(
  event: { clipboardData: DataTransfer; preventDefault: () => void },
  ptyId: string,
  done: (pasted: { text: string; error: TranslationKey | null; image: boolean }) => void,
): boolean {
  const data = event.clipboardData;
  // A shell selection can contain file:// URLs, including in its HTML
  // formatting. Leave text insertion and selection replacement to the box.
  const plain = data.getData("text/plain");
  const uriList = data.getData("text/uri-list");
  // A browser hands a pasted picture over as a file with bytes and no path.
  if (isServerClient() && data.files?.length && !plain) {
    event.preventDefault();
    void uploadPastedImages(ptyId, Array.from(data.files)).then((pasted) => done({ ...pasted, image: true }));
    return true;
  }
  const files = data.files?.length || uriList ? parseDroppedFiles(data) : [];
  if (plain && !data.files?.length && plain.trim() !== uriList.trim()
      && plain.trim() !== files.map(file => file.path).join("\n")) return false;
  if (files.length > 0) {
    event.preventDefault();
    void deliverDrop(ptyId, files, true).then((pasted) => done({ ...pasted, image: false }));
    return true;
  }
  if (plain) return false;
  event.preventDefault();
  void pasteClipboardImage(ptyId, true).then((pasted) => done({ ...pasted, image: true }));
  return true;
}

/** `current` with `text` put in at offset `at`, a space before it unless it
 *  starts the text or follows whitespace: how a box for an agent tab takes an
 *  `@` reference, a pasted file or a dictated piece. */
export function spliceSpaced(current: string, at: number, text: string): string {
  const before = current.slice(0, at);
  return `${before}${before && !/\s$/.test(before) ? " " : ""}${text}${current.slice(at)}`;
}

type ReaderInsert = (text: string) => void;
const readerInserts = new Map<string, ReaderInsert>();

/** The Reader's composer for `ptyId` takes dropped text through this while it
 *  is mounted. Returns the unsubscribe. */
export function onReaderInsert(ptyId: string, insert: ReaderInsert): () => void {
  readerInserts.set(ptyId, insert);
  return () => {
    if (readerInserts.get(ptyId) === insert) readerInserts.delete(ptyId);
  };
}

/** Put `text` into the Reader's composer of `ptyId`; false when none is
 *  mounted (the caller types it into the terminal instead). */
export function insertIntoReader(ptyId: string, text: string): boolean {
  const insert = readerInserts.get(ptyId);
  if (!insert) return false;
  insert(text);
  return true;
}
