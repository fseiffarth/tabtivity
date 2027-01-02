/**
 * Where a markup object's file opens on the phone (`docs/markup_objects_plan.md`
 * §6): the viewer's scope, the file row and — for a project file — its folder
 * trail and folder token, from the row the host sends with a summary or an
 * object (`file`, `PhoneMarkupFile`), or an outbox copy by its leaf
 * (`outbox`). A markup with neither (a project file while the desktop's file
 * switch is off) opens nowhere: the list dims it with "Open it on the
 * desktop". Pure.
 */
import type { OutboxFile, PhoneMarkupFile, ViewerScope } from "../api";
import type { MarkupKind } from "./object";

/** What a viewer needs to show a markup's file. */
export type MarkupOpen = { id: string; scope: ViewerScope; file: OutboxFile; place?: string; folder?: string };

/** A picture's type by its leaf, for an outbox copy the host names by leaf
 * alone. */
function imageKind(name: string): string {
  const ext = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  return ext === "jpg" || ext === "jpeg" ? "image/jpeg" : ext === "gif" ? "image/gif" : ext === "webp" ? "image/webp" : "image/png";
}

/** A copy's type by its leaf and the markup's kind: a picture's own, a PDF's,
 * for a 3D model none (the viewer picks it by the name's extension), and for
 * a text document the plain text the outbox lists one as. */
function copyKind(kind: MarkupKind | undefined, name: string): string {
  return kind === "image" ? imageKind(name) : kind === "model" ? "application/octet-stream" : kind === "text" ? "text/plain" : "application/pdf";
}

/** The viewer target of a markup of project `projectId`: its project file
 * (`file`, the drawer's row) when the host sent one, else its outbox copy by
 * the stamped leaf (`outbox`), else null — not openable on this phone. */
export function markupOpenOf(
  projectId: string,
  markup: { id: string; kind?: MarkupKind; file: PhoneMarkupFile | null | undefined; outbox?: string | null },
): MarkupOpen | null {
  if (!projectId || projectId.startsWith("tab:")) return null;
  const row = markup.file;
  if (row) {
    return {
      id: markup.id,
      scope: { files: projectId },
      file: { name: row.name, kind: row.kind, size: row.size, modified: row.modified, ref: row.token },
      place: row.place,
      ...(row.folder ? { folder: row.folder } : {}),
    };
  }
  const leaf = markup.outbox;
  if (!leaf) return null;
  // The host names the copy by its leaf: its size and time come with the bytes.
  return { id: markup.id, scope: { project: projectId }, file: { name: leaf, kind: copyKind(markup.kind, leaf), size: 0, modified: 0 } };
}

/** A key that tells two opened files apart (not a token: a listing seals it
 * afresh): where it is read from, its folder and name. */
export function openKey(open: Pick<MarkupOpen, "scope" | "file" | "place">): string {
  return "files" in open.scope ? `files:${open.place ?? ""}/${open.file.name}` : `outbox:${open.file.name}`;
}

/** `open` with its outbox copy's row from the outbox listing `rows`, which
 * has the size and time a name alone lacks; a project file, or a copy not
 * listed, as it is. */
export function withOutboxRow(open: MarkupOpen, rows: readonly OutboxFile[]): MarkupOpen {
  if ("files" in open.scope) return open;
  const row = rows.find((one) => one.name === open.file.name);
  return row ? { ...open, file: row } : open;
}
