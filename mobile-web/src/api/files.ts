import type { DocStatus } from "../../../src/lib/projects/docStatus";
import type { Mark } from "../markup/layer";
import { appleTouchDevice } from "../platform";
import { ApiError, HOST_SEARCH_TIMEOUT, MARKUP_TIMEOUT, api, postFile } from "./core";
import type { PhoneMarkupFile } from "./markup";

/** A file the phone dropped into the tab's project inbox. `reference` is
 * project-relative (`.tabtivity/inbox/<file>`) — the one path shape that crosses
 * this boundary, because it carries no host component and is exactly what the
 * agent needs after an `@`. */
export interface InboxAttachment { name: string; reference: string; size: number }
/** Mirrors the desktop's `inbox::MAX_INBOX_FILE`; checked here first so an
 * oversized pick fails before any bytes leave the phone. */
export const MAX_INBOX_FILE = 24 * 1024 * 1024;
/** The largest file the phone fetches whole into its memory (Share), and the
 * largest a drop box or a remote host hands over whole
 * (`outbox::MAX_OUTBOX_FILE`, `host_files::read_on`); past it the remote
 * side's raw route answers `file_too_large` unless asked for a range. This
 * computer's files stream with no cap (`serve::from_file`). A longer text is
 * answered with its head. */
export const MAX_VIEW_FILE = 24 * 1024 * 1024;
/** The largest picture or PDF of this computer's the viewer draws: the file
 * streams, but an `<img>` or pdf.js holds the whole of it in the phone. */
export const MAX_LOCAL_VIEW = 200 * 1024 * 1024;

/** A film or a sound: played by the phone's own player, which asks for
 * ranges, so it streams from either side whatever its size. */
export const isMedia = (kind: string) => kind.startsWith("video/") || kind.startsWith("audio/");

/** A picture every phone can draw to mark up: not a GIF, and not a HEIC or
 * HEIF, which an Android phone cannot decode. */
export const markablePicture = (kind: string) => kind.startsWith("image/") && !["image/gif", "image/heic", "image/heif"].includes(kind);

/** What the viewer may do with a file from `scope`: `show` it (draw, play,
 * read its head) and `save` it whole. This computer's side streams any size;
 * a remote host or a drop box hands over at most `MAX_VIEW_FILE` whole —
 * though a film or a sound plays from either by ranges. */
export function viewLimits(scope: ViewerScope, kind: string, size: number): { show: boolean; save: boolean } {
  const local = "files" in scope && scope.on !== "host";
  const text = kind.startsWith("text/");
  return {
    show: text || isMedia(kind) || size <= (local ? MAX_LOCAL_VIEW : MAX_VIEW_FILE),
    save: text || local || size <= MAX_VIEW_FILE,
  };
}
/** The `accept` of the fallback `<input>` behind every "a file from this
 * phone" picker (see `pickPhoneFiles`). The wildcards cover every type between
 * them — an unknown file is `application/octet-stream`. An iPhone or iPad
 * gets none: iOS turns `accept` into file types and knows no type for
 * `application/*` or `text/*`, so its Files picker would grey out everything
 * but media, while a bare input there already offers every file. */
export function phoneFileAccept(device = appleTouchDevice()): string | undefined {
  return device ? undefined : "application/*,text/*,image/*,video/*,audio/*";
}
export const ANY_FILE_ACCEPT = phoneFileAccept();

type OpenFilePicker = (options: { multiple: boolean }) => Promise<Array<{ getFile(): Promise<File> }>>;

/** Opens the phone's own file picker for "a file from this phone" and hands
 * the picks to `onFiles`. Android Chrome routes every `<input type=file>`
 * through a chooser of the camera plus whichever app takes GET_CONTENT — on
 * many phones only the photo picker, so internal storage and the SD card are
 * out of reach whatever the `accept` says. `showOpenFilePicker` launches the
 * system Files picker (OPEN_DOCUMENT) directly. Where it is missing (iOS,
 * older Chrome) or refuses, `fallback` — an `ANY_FILE_ACCEPT` input — is
 * clicked instead. Must run inside the tap that asked for it. */
export function pickPhoneFiles(fallback: HTMLInputElement | null, onFiles: (files: File[]) => void): void {
  const picker = (window as { showOpenFilePicker?: OpenFilePicker }).showOpenFilePicker;
  if (typeof picker !== "function") {
    fallback?.click();
    return;
  }
  let handles: ReturnType<OpenFilePicker>;
  try {
    handles = picker.call(window, { multiple: true });
  } catch {
    fallback?.click();
    return;
  }
  void handles.then(
    (picked) => Promise.all(picked.map((handle) => handle.getFile())).then(onFiles),
    (error: unknown) => {
      // Backing out of the picker is an AbortError — nothing was asked for.
      if (error instanceof DOMException && error.name === "AbortError") return;
      fallback?.click();
    },
  );
}

/** One image the desktop offers the composer: the clipboard's image or a
 * recent file of its screenshot/picture folders. `id` is opaque and `source`
 * a folder *label* — the desktop keeps every path. */
export interface DesktopImage {
  id: string;
  name: string;
  source: string;
  size?: number;
  age_secs?: number;
  width?: number;
  height?: number;
}

/** `GET /api/v1/tabs/{id}/desktop-images` — what the desktop would copy into
 * this tab's project inbox. The desktop may probe its clipboard for this,
 * which is bounded on its side. */
export async function listDesktopImages(tabId: string): Promise<DesktopImage[]> {
  const { images } = await api<{ images: DesktopImage[] }>(`/api/v1/tabs/${encodeURIComponent(tabId)}/desktop-images`);
  return images;
}

/** `POST /api/v1/tabs/{id}/desktop-images` — copy one listed image into the
 * project inbox; answers like the phone's own upload, with the reference. */
export async function attachDesktopImage(tabId: string, imageId: string): Promise<InboxAttachment> {
  const { attachment } = await api<{ attachment: InboxAttachment }>(
    `/api/v1/tabs/${encodeURIComponent(tabId)}/desktop-images`,
    { method: "POST", body: JSON.stringify({ image_id: imageId }) },
    30_000,
  );
  return attachment;
}

/** One picture the agent left for the phone in the project's `.tabtivity/outbox/`
 * (`outbox.rs`) — the mirror of the inbox. `name` is the leaf the desktop
 * validated and the only thing the phone hands back; `kind` is what the
 * bytes say, not the extension; `modified` is unix seconds. */
export interface OutboxFile {
  name: string; kind: string; size: number; modified: number;
  /** `name` without the `YYYYMMDD-HHMMSS-` stamps each send put in front —
   * what it was called when it was sent. Project files have none. */
  original?: string;
  /** Sent by `tabtivity-send` from the tab this listing was read through — the
   * one chat that shows it. Absent otherwise; the gallery lists every file. */
  from_tab?: boolean;
  /** What the file is fetched by when that is not its name: a project file's
   * sealed token (`ProjectFileEntry.token`). Outbox files have none. */
  ref?: string;
  /** An outbox copy's project file — the one `tabtivity-send` copied — sealed
   * as the files drawer rows it. Only while the drawer is switched on, and
   * only for a file it would list: the viewer then reads and marks up that
   * file itself, so its marks are the drawer's (`OutboxViewer`). */
  file_row?: PhoneMarkupFile;
  /** The file has an open markup object: `needs` while a question or ticked
   * marks wait on the reader (`docs/markup_objects_plan.md` §2.5). */
  markup?: "open" | "needs";
}

/** The name a file is shown, saved and shared as: an outbox leaf without the
 * send stamps the desktop put in front (`outbox::sent_name`), else its name.
 * `name` stays what the phone asks for it by. */
export function sentName(file: OutboxFile): string {
  return file.original || file.name;
}

/** Which door onto one project's outbox a read goes through: the session the
 * files were sent from (the Focus screen), or the project itself (the project
 * screen's shelf, which has no tab to name and outlives every closed one).
 * Both answer the same directory — the outbox belongs to the project. */
export type OutboxScope = { tab: string } | { project: string };

function outboxBase(scope: OutboxScope): string {
  return "tab" in scope
    ? `/api/v1/tabs/${encodeURIComponent(scope.tab)}/outbox`
    : `/api/v1/projects/${encodeURIComponent(scope.project)}/outbox`;
}

/** `GET …/outbox` — the files the desktop put out for the phone, newest
 * first. Read from disk by the sidecar, so it answers with the desktop closed
 * too. */
export async function listOutbox(scope: OutboxScope, signal?: AbortSignal): Promise<OutboxFile[]> {
  const { files } = await api<{ files: OutboxFile[] }>(outboxBase(scope), { signal });
  return files;
}

/** The URL an `<img>` loads one outbox image from — same origin, so the
 * session cookie rides along and the CSP's `img-src 'self'` lets it render.
 * `v` names this version of the file (time and size): the sidecar lets the
 * phone keep a versioned picture, so the chat's album, the viewer, its Share
 * and a remounted chat read the bytes over the radio once, and a file
 * rewritten under the same name is a new URL. */
export function outboxFileUrl(scope: OutboxScope, file: Pick<OutboxFile, "name" | "modified" | "size">, download = false): string {
  return `${outboxBase(scope)}/${encodeURIComponent(file.name)}?v=${file.modified}-${file.size}${download ? "&download=1" : ""}`;
}

/** Which side of the file browser: this computer's folder, or (`host`) a
 * remote project's tree on its host. */
export type FilesSide = "here" | "host";

/** Where the full-screen viewer reads a file from: one project's outbox (by
 * its tab or the project), `files` — the project's own tree through the
 * read-only file browser, where a file is fetched by its sealed `ref`, on the
 * remote side with `on: "host"` — or `inbox`, what the phone sent into a
 * tab's project inbox (by the tab). */
export type ViewerScope = OutboxScope | { files: string; on?: "host" } | { inbox: string };

/** The query a file-browser request names its side by: none for this computer. */
const sideQuery = (side: FilesSide | undefined) => side === "host" ? "on=host" : "";

/** The URL a file the phone sent into a tab's project inbox loads from (its
 * leaf, out of the phone's own `@` reference) — same origin, so an `<img>`
 * rides the session cookie as an outbox picture does. */
export function inboxFileUrl(tabId: string, name: string, download = false): string {
  return `/api/v1/tabs/${encodeURIComponent(tabId)}/inbox/${encodeURIComponent(name)}${download ? "?download=1" : ""}`;
}

/** `DELETE …/inbox/{name}` — drop one file the phone sent into the tab's
 * project inbox (a hold on its card → Delete). Only a leaf the inbox would
 * serve goes; the route carries the exact-origin check. */
export async function deleteInboxFile(tabId: string, name: string): Promise<void> {
  await api<{ removed: boolean }>(`/api/v1/tabs/${encodeURIComponent(tabId)}/inbox/${encodeURIComponent(name)}`, { method: "DELETE" });
}

/** `GET …/inbox?names=` — the files among `names` (inbox leaves) the tab's
 * project inbox holds, typed by their bytes on the desktop, in the order
 * asked; a leaf that is gone is simply missing from the answer. */
export async function describeInbox(tabId: string, names: readonly string[], signal?: AbortSignal): Promise<OutboxFile[]> {
  const query = new URLSearchParams({ names: names.join(",") });
  const { files } = await api<{ files?: OutboxFile[] }>(`/api/v1/tabs/${encodeURIComponent(tabId)}/inbox?${query}`, { signal });
  return Array.isArray(files) ? files : [];
}

/** The URL one file loads from, for whichever door `scope` names. */
export function viewerFileUrl(scope: ViewerScope, file: OutboxFile, download = false): string {
  if ("inbox" in scope) return inboxFileUrl(scope.inbox, file.name, download);
  if ("files" in scope) {
    return `/api/v1/projects/${encodeURIComponent(scope.files)}/files/raw?f=${encodeURIComponent(file.ref ?? "")}${download ? "&download=1" : ""}${scope.on === "host" ? "&on=host" : ""}`;
  }
  return outboxFileUrl(scope, file, download);
}

/** Open one of the file URLs above in the browser's own tab (its PDF viewer).
 * From the installed app that tab is a navigation from outside the site, so
 * the `SameSite=Strict` session cookie stays behind and the file answered
 * `authentication_required`; the URL goes out with a short-lived ticket for
 * exactly that file instead (`POST /api/v1/open-ticket`). If none can be had
 * the plain URL still opens — in a browser tab of the site the cookie rides.
 * The installed app on an iPhone or iPad cannot be got back to from there
 * (`openingOutsideStrands`): callers keep the file inside the app instead.
 *
 * Resolves `"host_outdated"` (nothing opened) when the host is too old to mint
 * a ticket: the caller says so where the reader is looking
 * (`mobile.open.hostOutdated`), in place of a browser `alert()`. */
export async function openOutside(url: string): Promise<"opened" | "host_outdated"> {
  let target = url;
  try {
    const minted = await api<{ url?: unknown }>("/api/v1/open-ticket", { method: "POST", body: JSON.stringify({ url }) });
    if (typeof minted.url === "string") target = minted.url;
  } catch (error) {
    // A mobile host older than the ticket route knows the path only as a
    // static GET: a bodiless 405 (or 404). The plain URL would only show the
    // browser `authentication_required` there, so say why instead.
    if (error instanceof ApiError && error.code === "request_failed" && (error.status === 404 || error.status === 405)) {
      return "host_outdated";
    }
  }
  window.open(target, "_blank", "noopener");
  return "opened";
}

/** One row of a project folder (`files.rs`): `token` is a sealed path the
 * phone can only hand back, `kind` is `"dir"` or the media type the file's
 * first bytes announce, `modified` and `created` are unix seconds — `created`
 * missing where the desktop's filesystem keeps no birth time. */
export interface ProjectFileEntry {
  token: string; name: string; kind: string; size: number; modified: number; created?: number; ignored?: boolean
  /** A folder's item count, `MAX_ENTRIES + 1` (501) meaning "500+"; missing = unknown (not counted, or an older host) — never render it as 0. */
  items?: number
  /** The file has an open markup object: `needs` while a question or ticked
   * marks wait on the reader (`docs/markup_objects_plan.md` §2.5). */
  markup?: "open" | "needs"
}
/** `uploads`: whether **Upload here** may add files to this folder — the
 * desktop's "Phone may add files to projects" switch is on and no folder on
 * the way down starts with a dot. An older desktop omits it (no uploads).
 * `remarks`: whether the PDF reader's **Remarks** may write into a PDF of the
 * project ("Phone may write remarks into PDFs"); omitted by an older desktop.
 * `decks`: whether a deck sidecar (`*.tabdeck.json`) of this folder opens as
 * the touch editor — the desktop's deck presenter experiment and the project
 * files are on; omitted by an older desktop and always false on the remote
 * side, where a deck stays its JSON text. Saving it also needs `uploads`. */
export interface ProjectFileListing {
  entries: ProjectFileEntry[]; truncated: boolean; uploads?: boolean; remarks?: boolean; decks?: boolean
  /** git could not say which rows it ignores, so ignored ones sit among the rest. Missing when it could, or from an older desktop. */
  git_unread?: boolean
  /** The project root's catalog docs and the state each is in (the desktop tree's "Project docs" group; names only, in the catalog's order). Root of this computer's side only; missing in any folder, on the remote side, from an older desktop, or when the read timed out — the plain group then. A ghost row is `state === "missing" && creatable`. */
  docs?: DocStatus[]
  /** The rows the desktop side panel hides by ending for this project (its "Hidden by extension" group), by name; the library folds them into Hidden. Missing from an older desktop. */
  hidden_ext?: string[]
}

/** `GET /api/v1/projects/{id}/files[?dir=<token>][&on=host]` — one folder of
 * the project; no `dir` is the project's root. Answers only while the
 * desktop's "Project files on the phone" switch is on (`files_off` else). The
 * remote side (`side` `host`) answers `host_offline` while the desktop holds
 * no connection to the host. */
export async function listProjectFiles(projectId: string, dir: string | undefined, signal?: AbortSignal, side?: FilesSide): Promise<ProjectFileListing> {
  const query = [dir ? `dir=${encodeURIComponent(dir)}` : "", sideQuery(side)].filter(Boolean).join("&");
  return api<ProjectFileListing>(`/api/v1/projects/${encodeURIComponent(projectId)}/files${query ? `?${query}` : ""}`, { signal });
}

/** What looking one file or folder up answers: its row; `null` when it is no
 * longer there; `unlisted` when an older desktop (no `files/entry` route) was
 * asked by listing the folder, which was cut at its cap before the name. */
export type ProjectFileLookup = ProjectFileEntry | null | "unlisted";

/** `GET /api/v1/projects/{id}/files/entry?name=<leaf>[&dir=<token>][&on=host]`
 * — one file or folder of the folder `dir` seals (none: the root), as its
 * listing rows it, without listing the folder: what favorites, recents and
 * Mark up's Reload ask. The same path always carries the same token. An older
 * desktop has no such route (a bodiless 404 or 405): the folder is listed
 * instead, as before. */
export async function lookUpProjectFile(projectId: string, dir: string | undefined, name: string, side?: FilesSide, signal?: AbortSignal): Promise<ProjectFileLookup> {
  const query = [`name=${encodeURIComponent(name)}`, dir ? `dir=${encodeURIComponent(dir)}` : "", sideQuery(side)].filter(Boolean).join("&");
  try {
    const answer = await api<{ entry?: ProjectFileEntry }>(`/api/v1/projects/${encodeURIComponent(projectId)}/files/entry?${query}`, { signal });
    if (!answer.entry?.token) throw new ApiError(200, "malformed_response");
    return answer.entry;
  } catch (reason) {
    if (reason instanceof ApiError && reason.code === "file_not_found") return null;
    const olderHost = reason instanceof ApiError && reason.code === "request_failed" && (reason.status === 404 || reason.status === 405);
    if (!olderHost) throw reason;
  }
  const listing = await listProjectFiles(projectId, dir, signal, side);
  return listing.entries.find((entry) => entry.name === name) ?? (listing.truncated ? "unlisted" : null);
}

/** A file or folder whose name matched a search: its row, and the sealed
 * folders from the project root down to its own (empty at the root) — the
 * drawer's trail to stand in when it is opened. */
export interface ProjectFileHit extends ProjectFileEntry { trail: { token: string; name: string }[] }
export interface ProjectFileSearch { hits: ProjectFileHit[]; truncated: boolean }

/** Where a search looks: inside the folder `dir` seals (the whole project
 * without one), and with `ignored` what git ignores too (this computer's side;
 * the host's walk has no git listing to leave things out). An older desktop
 * ignores both. */
export interface FileSearchScope { dir?: string; ignored?: boolean }

/** `GET /api/v1/projects/{id}/files/search?q=<words>[&dir=<token>][&ignored=1]`
 * — the project's files and folders whose names hold every word, any case,
 * the closest first. In a git repo what git ignores is not searched unless
 * `ignored` asks for it. Behind the same switch as the listing. */
export async function searchProjectFiles(projectId: string, query: string, signal?: AbortSignal, side?: FilesSide, scope: FileSearchScope = {}): Promise<ProjectFileSearch> {
  const on = sideQuery(side);
  const params = [
    `q=${encodeURIComponent(query)}`,
    scope.dir ? `dir=${encodeURIComponent(scope.dir)}` : "",
    scope.ignored && !on ? "ignored=1" : "",
    on,
  ].filter(Boolean).join("&");
  return api<ProjectFileSearch>(`/api/v1/projects/${encodeURIComponent(projectId)}/files/search?${params}`, { signal }, on ? HOST_SEARCH_TIMEOUT : undefined);
}

/** `POST /api/v1/projects/{id}/files/upload?name=…[&dir=<token>]` — the
 * drawer's **Upload here**: the raw file as a new file in the folder `dir`
 * names (none: the project root). Add-only: the desktop keeps the phone's
 * name unless it is taken (`name-2.pdf`), and answers the new file's row. */
export async function uploadProjectFile(projectId: string, dir: string | undefined, file: Blob, name: string): Promise<ProjectFileEntry> {
  const folder = dir ? `&dir=${encodeURIComponent(dir)}` : "";
  const [status, body] = await postFile<{ file?: ProjectFileEntry }>(
    `/api/v1/projects/${encodeURIComponent(projectId)}/files/upload?name=${encodeURIComponent(name)}${folder}`,
    file,
  );
  if (!body?.file?.token) throw new ApiError(status, "malformed_response");
  return body.file;
}

/** The largest file **Upload here** takes from the files library: the desktop
 * stages the body on disk as it arrives (`uploads::MAX_UPLOAD_FILE`). The
 * chat's sends keep `MAX_INBOX_FILE`. */
export const MAX_UPLOAD_FILE = 1024 * 1024 * 1024;

/** `POST /api/v1/projects/{id}/files/folder?name=&dir=` — **New folder** in the
 * folder at `dir` (none: the root), behind the upload switch; answers the new
 * folder's row. A taken name is `already_exists`. */
export async function makeProjectFolder(projectId: string, dir: string | undefined, name: string): Promise<ProjectFileEntry> {
  const folder = dir ? `&dir=${encodeURIComponent(dir)}` : "";
  const body = await api<{ entry?: ProjectFileEntry }>(
    `/api/v1/projects/${encodeURIComponent(projectId)}/files/folder?name=${encodeURIComponent(name)}${folder}`,
    { method: "POST" },
  );
  if (!body?.entry?.token) throw new ApiError(200, "malformed_response");
  return body.entry;
}

/** `POST /api/v1/projects/{id}/files/docs?name=<leaf>` — a ghost row's
 * **Create**: the catalog doc `name` written into the project root from its
 * template, behind the upload switch; answers the new file's row. A taken name
 * is `already_exists`, one outside the catalog's creatable docs
 * `invalid_request`. Nothing is overwritten and there is no Undo. */
export async function createProjectDoc(projectId: string, name: string): Promise<ProjectFileEntry> {
  const body = await api<{ entry?: ProjectFileEntry }>(
    `/api/v1/projects/${encodeURIComponent(projectId)}/files/docs?name=${encodeURIComponent(name)}`,
    { method: "POST" },
  );
  if (!body?.entry?.token) throw new ApiError(200, "malformed_response");
  return body.entry;
}

/** `DELETE /api/v1/projects/{id}/files/folder?f=<token>` — Undo of a **New
 * folder**: only one this phone made in the last hour, and only while empty. */
export async function undoProjectFolder(projectId: string, token: string): Promise<void> {
  await api<{ removed: boolean }>(`/api/v1/projects/${encodeURIComponent(projectId)}/files/folder?f=${encodeURIComponent(token)}`, { method: "DELETE" });
}

/** Where **Download as zip** loads the folder at `dir` from (none: the root);
 * same origin, so the download rides the session cookie. */
export function projectFolderZipUrl(projectId: string, dir: string | undefined): string {
  return `/api/v1/projects/${encodeURIComponent(projectId)}/files/zip${dir ? `?dir=${encodeURIComponent(dir)}` : ""}`;
}

/** Whether the folder at `dir` can be zipped (`folder_too_large` thrown when
 * not): asked before the download, which could otherwise only save the
 * refusal. `skipped` counts the files left out for a name that is unsafe to
 * write into a zip (backslash, control character, leading `-` or `~`). */
export async function checkProjectFolderZip(projectId: string, dir: string | undefined): Promise<{ files: number; bytes: number; skipped?: number }> {
  const url = projectFolderZipUrl(projectId, dir);
  return api<{ files: number; bytes: number; skipped?: number }>(`${url}${url.includes("?") ? "&" : "?"}check=1`);
}

/** `DELETE /api/v1/projects/{id}/files/upload?f=<token>` — Undo of an
 * upload: the desktop deletes the file only while it is one this feature
 * wrote and still unchanged (`file_not_found` else). */
export async function undoProjectUpload(projectId: string, token: string): Promise<void> {
  await api<{ undone: boolean }>(`/api/v1/projects/${encodeURIComponent(projectId)}/files/upload?f=${encodeURIComponent(token)}`, { method: "DELETE" });
}

/** A file looked up again (`lookUpProjectFile`) as the viewer takes it:
 * `null` when it is gone, is a folder now, or could not be found unlisted. */
export async function lookUpFileRow(projectId: string, folder: string | undefined, name: string, side?: FilesSide): Promise<ProjectFileEntry | null> {
  const found = await lookUpProjectFile(projectId, folder, name, side);
  return found && found !== "unlisted" && found.kind !== "dir" ? found : null;
}

/** Mark up's Reload for a project file opened by its sealed row rather than
 * from the drawer (the Focus banner's question, an outbox copy's origin):
 * the file looked up again in its folder (`folder`, the row's token; none at
 * the root), for its fresh token, size and time — `null` when it is gone. */
export function refreshProjectFile(projectId: string, folder: string | undefined): (file: OutboxFile) => Promise<OutboxFile | null> {
  return async (file) => {
    const entry = await lookUpFileRow(projectId, folder, file.name);
    return entry ? { name: entry.name, kind: entry.kind, size: entry.size, modified: entry.modified, ref: entry.token } : null;
  };
}

/** One page of **Remarks**' marks, in the page's displayed units (the
 * markup layer's own): highlights (`box`) and notes (`text`) only. */
export interface RemarksPageBody { n: number; size: [number, number]; marks: Mark[] }

/** `POST /api/v1/projects/{id}/files/remarks?f=<token>` — the PDF reader's
 * **Remarks → Save into PDF**: the remarks go into the project PDF itself, appended as
 * the desktop's own remarks are kept (`remarks.rs`). `size` and `modified`
 * are the file as the phone opened it; a PDF changed since is refused with
 * `409 file_changed`, the switch off with `remarks_off`. Answers the file's
 * fresh row. */
export async function saveRemarks(projectId: string, token: string, body: { size: number; modified: number; pages: RemarksPageBody[] }): Promise<ProjectFileEntry> {
  const answer = await api<{ file?: ProjectFileEntry }>(
    `/api/v1/projects/${encodeURIComponent(projectId)}/files/remarks?f=${encodeURIComponent(token)}`,
    { method: "POST", body: JSON.stringify(body) },
    MARKUP_TIMEOUT,
  );
  if (!answer.file?.token) throw new ApiError(200, "malformed_response");
  return answer.file;
}

/** `GET /api/v1/projects/{id}/files/deck?f=<token>` — a deck sidecar and what
 * it draws (`deck.rs`). `text` is the file as written (the phone parses it
 * with `parseDeck`); `version` is the SHA-256 hex of those bytes, which
 * `saveDeckFile` hands back so the desktop saves only over the file the phone
 * read. `base` is the base PDF's files row (null: none, not a PDF, or not
 * found) and `assets` the images the deck's objects draw, keyed by the `src`
 * the deck wrote — both are ordinary rows the phone loads through
 * `viewerFileUrl`, never paths. Errors (`ApiError.code`): `files_off`,
 * `project_not_found`, `files_unavailable`, `decks_off` (the experiment is off
 * on the desktop), `file_not_found`, `unsupported` (not a deck's name; 415),
 * `file_too_large` (over 4 MiB; 413 — show the text view), `timeout`. */
export interface DeckFileRead {
  text: string; version: string; base: ProjectFileEntry | null; assets: Record<string, ProjectFileEntry>
}
export async function readDeckFile(projectId: string, token: string, signal?: AbortSignal): Promise<DeckFileRead> {
  const answer = await api<Partial<DeckFileRead>>(
    `/api/v1/projects/${encodeURIComponent(projectId)}/files/deck?f=${encodeURIComponent(token)}`,
    { signal },
    MARKUP_TIMEOUT,
  );
  if (typeof answer.text !== "string" || typeof answer.version !== "string") throw new ApiError(200, "malformed_response");
  return { text: answer.text, version: answer.version, base: answer.base ?? null, assets: answer.assets ?? {} };
}

/** The largest deck the desktop reads or writes (`deck::MAX_DECK`, bytes of
 * UTF-8): a bigger text is not sent — the save would be refused with 413. */
export const MAX_DECK_FILE = 4 * 1024 * 1024;

/** What a deck save answers: the new `version` (the next save names it) and
 * the file's fresh row (token, size, modified). */
export interface DeckFileSaved { version: string; file: ProjectFileEntry }

/** `POST /api/v1/projects/{id}/files/deck?f=<token>&version=<hex>` — saves the
 * deck over its own file, the **raw deck text as the body** (what
 * `serializeDeck` writes), provided the file's bytes still hash to `version`
 * (the one `readDeckFile` or the last save answered). Needs the deck
 * experiment and "Phone may add files to projects" (`listing.uploads`). Never
 * creates a file and writes only a deck's own name. Errors (`ApiError.code`,
 * status): `file_changed` (409 — the file changed since the phone read it: stop
 * saving, offer Reload), `uploads_off` (403 — the switch is off, or a
 * dot-folder), `decks_off` (404), `file_not_found` (404 — gone, or a link),
 * `unsupported` (415), `invalid` (400 — not a deck object with a numeric
 * `version` and a `slides` array, or a malformed version), `file_too_large`
 * (413), `deck_failed` (500 — the write failed and the old bytes were put
 * back), `invalid_origin` (403), `files_off`, `project_not_found`, `timeout`,
 * `offline`. A failed save left the file as it was, so it may be retried. */
export async function saveDeckFile(projectId: string, token: string, version: string, text: string): Promise<DeckFileSaved> {
  const answer = await api<Partial<DeckFileSaved>>(
    `/api/v1/projects/${encodeURIComponent(projectId)}/files/deck?f=${encodeURIComponent(token)}&version=${encodeURIComponent(version)}`,
    { method: "POST", body: text, headers: { "Content-Type": "text/plain; charset=utf-8" } },
    MARKUP_TIMEOUT,
  );
  if (typeof answer.version !== "string" || !answer.file?.token) throw new ApiError(200, "malformed_response");
  return { version: answer.version, file: answer.file };
}

/** The five presses a clicker may send; never end, goto or the grid. `next` /
 * `prev` are the presenter's Space / ← (a build step, else a slide);
 * `next_slide` / `prev_slide` its ↓ / ↑; `black` its B. */
export type PresentAction = "next" | "prev" | "next_slide" | "prev_slide" | "black"

/** One talk a deck presenter runs on the desktop (`protocol::MobilePresentTalk`).
 * `id` is opaque and lives as long as the presenter does; `name` is the deck's
 * leaf name. `slide` / `total` count the talk's frames (what the presenter's
 * header counts), `step` / `steps` the build step of the slide,
 * `overlay` / `overlays` the Beamer overlay page (absent when the frame has
 * none), `stop` the stop index to echo as `from`. `notes` is the current
 * slide's speaker notes (at most 8 KiB, control characters stripped; newlines
 * kept). `black`: the screen is blanked. `elapsedMs` / `paused`: the talk's
 * clock as of the answer — tick it locally between polls. */
export interface PresentingTalk {
  /** `folder`: the deck's folder name, only when two running talks share `name`. */
  id: string; name: string; folder?: string; slide: number; total: number; step: number; steps: number
  overlay?: number; overlays?: number; stop: number; notes: string; black: boolean; elapsedMs: number; paused: boolean
}

/** `GET /api/v1/projects/{id}/presenting` — the talks of this project a deck
 * presenter runs in the desktop window right now (none: `talks` is empty).
 * Cheap while idle: the sidecar answers `{ talks: [] }` without asking the
 * window whenever the deck experiment is off. `desktop_available: false`: no
 * desktop window is open. Errors: `project_not_found`, `files_off`,
 * `files_unavailable` (a box or the root console), `desktop_unavailable`
 * (503). A caller that only decorates a screen treats any error as no talks.
 * `deckToken` (the open deck's files token) narrows the answer to that very
 * file's talks, so same-named decks in other folders never match. */
export async function listPresenting(projectId: string, signal?: AbortSignal, deckToken?: string): Promise<{ talks: PresentingTalk[]; desktop_available?: boolean }> {
  const only = deckToken ? `?f=${encodeURIComponent(deckToken)}` : "";
  const answer = await api<{ talks?: PresentingTalk[]; desktop_available?: boolean }>(
    `/api/v1/projects/${encodeURIComponent(projectId)}/presenting${only}`,
    { signal },
  );
  return { talks: Array.isArray(answer.talks) ? answer.talks : [], desktop_available: answer.desktop_available };
}

/** `POST /api/v1/projects/{id}/presenting/{talk}/step` — one clicker press for
 * a talk `listPresenting` named. `from` is the talk's `stop` as the phone saw it:
 * the presenter then moves only if it still stands there, so a double tap or a
 * retry moves one stop, not two. Errors: `not_presenting` (404 — the talk ended
 * or is another project's: stop and say so), `desktop_unavailable` (503),
 * `decks_off` (404), `invalid_request` (400), `invalid_origin`. */
export async function stepPresenting(projectId: string, talk: string, action: PresentAction, from?: number): Promise<void> {
  await api<{ seen: boolean }>(
    `/api/v1/projects/${encodeURIComponent(projectId)}/presenting/${encodeURIComponent(talk)}/step`,
    { method: "POST", body: JSON.stringify(from === undefined ? { action } : { action, from }) },
  );
}

/** `DELETE …/outbox/{name}` — drop one of those files. The sidecar deletes
 * only a leaf its own listing handed out, and the route carries the
 * exact-origin check every mutating one does; the caller drops the row it
 * asked about rather than waiting for the next poll. */
export async function deleteOutboxFile(scope: OutboxScope, name: string): Promise<void> {
  await api<{ removed: boolean }>(`${outboxBase(scope)}/${encodeURIComponent(name)}`, { method: "DELETE" });
}

/** `DELETE …/outbox` — the gallery's Delete all, to free the space: every
 * file the outbox would serve, past the listing's 40 too. Same exact-origin
 * check as one file's delete; answers how many files went and their bytes. */
export async function clearOutbox(scope: OutboxScope): Promise<{ removed: number; freed: number }> {
  return api<{ removed: number; freed: number }>(outboxBase(scope), { method: "DELETE" });
}

/** `POST /api/v1/tabs/{id}/inbox` — the raw file as the body, its name in the
 * query (a header cannot carry a non-Latin-1 photo-library name). */
export async function uploadToInbox(tabId: string, file: Blob, name: string): Promise<InboxAttachment> {
  const [status, body] = await postFile<{ attachment?: InboxAttachment }>(
    `/api/v1/tabs/${encodeURIComponent(tabId)}/inbox?name=${encodeURIComponent(name)}`,
    file,
  );
  if (!body?.attachment?.reference) throw new ApiError(status, "malformed_response");
  return body.attachment;
}

/** `POST /api/v1/projects/{id}/inbox` — the project screen's **＋ → Send a
 * file**: the same drop box as `uploadToInbox`, named by the project because
 * that screen has no tab to name. */
export async function uploadToProjectInbox(projectId: string, file: Blob, name: string): Promise<InboxAttachment> {
  const [status, body] = await postFile<{ attachment?: InboxAttachment }>(
    `/api/v1/projects/${encodeURIComponent(projectId)}/inbox?name=${encodeURIComponent(name)}`,
    file,
  );
  if (!body?.attachment?.reference) throw new ApiError(status, "malformed_response");
  return body.attachment;
}
