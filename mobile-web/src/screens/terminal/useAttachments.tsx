// The phone composer's ＋: files from the phone, its camera and gallery, a scan
// or the desktop's own pictures into the project inbox, and the sheets that ask
// which.
import { useT, type TranslationKey } from "../../../../src/lib/i18n";
import { OptionSheet, type SheetOption } from "../../components/OptionSheet";
import { AttachSheet, type AttachTile } from "../../components/AttachSheet";
import { useEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import {
  ANY_FILE_ACCEPT, ApiError, attachDesktopImage, listDesktopImages, MAX_INBOX_FILE, pickPhoneFiles,
  uploadToInbox, type DesktopImage, type TabRow,
} from "../../api";
import { ageLabel } from "../../terminal/fileLabels";
import { formatBytes } from "../../../../src/lib/formatBytes";
import { useDocumentScanner } from "../../scan/useDocumentScanner";
import { type InboxUpload } from "./terminalShared";

/** Why a phone file did not reach the project inbox, by the desktop's code. */
const UPLOAD_FAILURES: Record<string, TranslationKey> = {
  file_too_large: "mobile.sendToDesktop.tooLarge",
  empty_file: "mobile.sendToDesktop.empty",
  inbox_full: "mobile.projectInbox.full",
  project_unavailable: "mobile.projectInbox.unavailable",
  tab_not_found: "mobile.inbox.failed.tabGone",
  timeout: "mobile.sendToDesktop.timeout",
  offline: "mobile.sendToDesktop.offline",
  // The desktop's own refusals when the file comes from its side.
  image_not_found: "mobile.inbox.failed.imageGone",
  no_clipboard_image: "mobile.inbox.failed.clipboardGone",
  project_ineligible: "mobile.projectInbox.notShared",
  desktop_unavailable: "mobile.inbox.failed.desktopDown",
  desktop_images_off: "mobile.inbox.failed.desktopImagesOff",
};

/** Why the desktop could not say what it has to attach. */
const DESKTOP_LIST_FAILURES: Record<string, TranslationKey> = {
  desktop_unavailable: "mobile.desktopImages.failed.desktopDown",
  tab_not_found: "mobile.desktopImages.failed.tabGone",
  project_ineligible: "mobile.desktopImages.failed.notShared",
  timeout: "mobile.desktopImages.failed.timeout",
  offline: "mobile.desktopImages.failed.offline",
  // "Desktop pictures on the phone" is off on the desktop (gap 65).
  desktop_images_off: "mobile.desktopImages.failed.off",
};

/** "Screenshots · 3 min ago · 1.2 MB", or "Clipboard · 1920×1080". */
function desktopImageDescription(image: DesktopImage) {
  return [
    image.source,
    image.age_secs != null ? ageLabel(image.age_secs) : "",
    image.size != null ? formatBytes(image.size) : "",
    image.width != null && image.height != null ? `${image.width}×${image.height}` : "",
  ].filter(Boolean).join(" · ");
}

export function useAttachments({ tab, t, bare, composerInput, setDraft, setUploads, desktopImagesOff }: {
  tab: TabRow;
  t: ReturnType<typeof useT>;
  bare: boolean;
  composerInput: RefObject<HTMLTextAreaElement>;
  setDraft: Dispatch<SetStateAction<string>>;
  setUploads: Dispatch<SetStateAction<InboxUpload[]>>;
  /** The desktop shares no pictures with the phone: no Desktop tile. */
  desktopImagesOff: boolean;
}) {
  /** The composer's **+**: a phone file into the project inbox, an image
   * already on the desktop, or an `@`. */
  const [addSheet, setAddSheet] = useState(false);
  /** The "From the desktop" list: `null` while the desktop is being asked. */
  const [desktopSheet, setDesktopSheet] = useState(false);
  const [desktopImages, setDesktopImages] = useState<DesktopImage[] | null>(null);
  const [desktopFailure, setDesktopFailure] = useState<TranslationKey | "">("");
  const fileInput = useRef<HTMLInputElement>(null);
  /** The same drop, restricted to pictures and videos: an `accept` of media
   * types is what makes Android open the photo picker (and iOS the library)
   * instead of the file chooser `ANY_FILE_ACCEPT` lands in. */
  const galleryInput = useRef<HTMLInputElement>(null);
  /** The same drop, straight from the camera: `capture` skips every chooser
   * and opens it on Android and iOS alike. */
  const cameraInput = useRef<HTMLInputElement>(null);
  /** Bumped when the tab changes so a late upload result lands nowhere. */
  const uploadRun = useRef(0);
  const uploadSeq = useRef(0);
  useEffect(() => {
    setAddSheet(false);
    setDesktopSheet(false);
    uploadRun.current += 1;
  }, [tab.id]);
  /** Adds an `@` for the agent's file mentions to the draft — context is
   * resolved by the agent from the submitted message, not by the phone. */
  const addContext = () => {
    setDraft((current) => `${current}${current && !current.endsWith(" ") ? " " : ""}@`);
    composerInput.current?.focus();
  };
  /** Marks one file as landed: its row now holds the reference that Send
   * puts after the message (`withAttachments`). */
  const uploadLanded = (id: number, reference: string) => {
    setUploads((current) => current.map((upload) => upload.id === id ? { ...upload, reference } : upload));
  };
  /** Sends the picked files into the project inbox one by one; each one's
   * `@` reference goes with the next message once it lands. The reference is
   * the desktop's — the phone never composes a path. */
  const attachFromPhone = (files: ArrayLike<File> | null) => {
    if (!files || files.length === 0) return;
    const run = uploadRun.current;
    for (const file of Array.from(files)) {
      const id = ++uploadSeq.current;
      const name = file.name || "attachment";
      if (file.size > MAX_INBOX_FILE) {
        setUploads((current) => [...current, { id, name, source: "phone", failure: UPLOAD_FAILURES.file_too_large }]);
        continue;
      }
      // Only the formats an `<img>` shows everywhere — the inbox serves the same.
      const preview = /^image\/(png|jpeg|gif|webp)$/u.test(file.type) && typeof URL.createObjectURL === "function" ? URL.createObjectURL(file) : undefined;
      setUploads((current) => [...current, { id, name, source: "phone", preview }]);
      void uploadToInbox(tab.id, file, name).then(
        (attachment) => {
          if (uploadRun.current !== run) return;
          uploadLanded(id, attachment.reference);
        },
        (error: unknown) => {
          if (uploadRun.current !== run) return;
          const code = error instanceof ApiError ? error.code : "";
          const failure = UPLOAD_FAILURES[code] ?? "mobile.sendToDesktop.failed";
          setUploads((current) => current.map((upload) => upload.id === id ? { ...upload, failure } : upload));
        },
      );
    }
    composerInput.current?.focus();
  };
  /** The attach tray's **Scan**: the PDF is attached as a file from the phone is. */
  const scanner = useDocumentScanner({ testId: "inbox-scan", maxBytes: MAX_INBOX_FILE, onDone: (file) => attachFromPhone([file]) });
  /** A file for the typed answer under a question (`QuestionRows`): into the
   * project inbox as the composer's are, its reference typed into the
   * answer rather than held for the next message. */
  const attachToAnswer = (file: File) => uploadToInbox(tab.id, file, file.name || "attachment").then(
    (attachment) => attachment.reference,
    (error: unknown) => {
      const code = error instanceof ApiError ? error.code : "";
      throw new Error(t(UPLOAD_FAILURES[code] ?? "mobile.sendToDesktop.failed"));
    },
  );
  const dismissUpload = (id: number) => setUploads((current) => current.filter((upload) => upload.id !== id));
  /** Opens the desktop's list and asks for it. The list is read once per
   * opening — the sheet shows what the desktop had when it was asked, and a
   * screenshot taken meanwhile is one close-and-reopen away. */
  const openDesktopSheet = () => {
    const run = uploadRun.current;
    setDesktopImages(null);
    setDesktopFailure("");
    setDesktopSheet(true);
    void listDesktopImages(tab.id).then(
      (images) => { if (uploadRun.current === run) setDesktopImages(images); },
      (error: unknown) => {
        if (uploadRun.current !== run) return;
        const code = error instanceof ApiError ? error.code : "";
        setDesktopFailure(DESKTOP_LIST_FAILURES[code] ?? "mobile.desktopImages.failed.other");
        setDesktopImages([]);
      },
    );
  };
  /** Asks the desktop to copy one listed image into the project inbox — the
   * same row and the same `@` a file sent from the phone gets. */
  const attachFromDesktop = (imageId: string) => {
    const image = desktopImages?.find((entry) => entry.id === imageId);
    setDesktopSheet(false);
    if (!image) return;
    const run = uploadRun.current;
    const id = ++uploadSeq.current;
    setUploads((current) => [...current, { id, name: image.name, source: "desktop" }]);
    void attachDesktopImage(tab.id, image.id).then(
      (attachment) => {
        if (uploadRun.current !== run) return;
        uploadLanded(id, attachment.reference);
      },
      (error: unknown) => {
        if (uploadRun.current !== run) return;
        const code = error instanceof ApiError ? error.code : "";
        const failure = UPLOAD_FAILURES[code] ?? "mobile.inbox.failed.copy";
        setUploads((current) => current.map((upload) => upload.id === id ? { ...upload, failure } : upload));
      },
    );
    composerInput.current?.focus();
  };
  const pickAdd = (key: string) => {
    setAddSheet(false);
    if (key === "phone") {
      pickPhoneFiles(fileInput.current, attachFromPhone);
    } else if (key === "camera") {
      cameraInput.current?.click();
    } else if (key === "gallery") {
      galleryInput.current?.click();
    } else if (key === "scan") {
      scanner.open();
    } else if (key === "desktop") {
      openDesktopSheet();
    } else {
      addContext();
    }
  };
  /** The composer's ＋ sheet. The camera, gallery, scan, phone and desktop
   * tiles put a file in the mirror's inbox, which a tab on the remote host
   * cannot read (`tab_on_host`): such a tab keeps only the project reference.
   * A Tabby chat has no project to reference, so it keeps the other five. */
  const allAttachTiles: AttachTile[] = [
    { key: "camera", tone: "camera", label: t("mobile.add.camera"), hint: t("mobile.add.cameraHint"), untested: "mobile.add.camera",
      icon: <svg viewBox="0 0 24 24"><path d="M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1Z" /><circle cx="12" cy="13" r="3.5" /></svg> },
    { key: "gallery", tone: "gallery", label: t("mobile.add.gallery"), hint: t("mobile.add.galleryHint"),
      icon: <svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="8.5" cy="9.5" r="1.5" /><path d="m21 15-5-5-10 10" /></svg> },
    { key: "scan", tone: "scan", label: t("mobile.scan.tile"), hint: t("mobile.scan.tileHint"), untested: "mobile.scan",
      icon: <svg viewBox="0 0 24 24"><path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M4 12h16" /></svg> },
    { key: "phone", tone: "files", label: t("mobile.add.phone"), hint: t("mobile.add.phoneHint"),
      icon: <svg viewBox="0 0 24 24"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z" /><path d="M14 3v5h5" /></svg> },
    { key: "desktop", tone: "desktop", label: t("mobile.add.desktopTile"), hint: t("mobile.add.desktopHint"),
      icon: <svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="12" rx="2" /><path d="M8 20h8M12 16v4" /></svg> },
    { key: "project", tone: "project", label: t("mobile.add.project"), hint: t("mobile.add.projectHint"),
      icon: <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3.5" /><path d="M15.5 12v1.5a2.5 2.5 0 0 0 5 0V12a8.5 8.5 0 1 0-3.4 6.8" /></svg> },
  ];
  const shownAttachTiles = desktopImagesOff ? allAttachTiles.filter((tile) => tile.key !== "desktop") : allAttachTiles;
  const attachTiles = tab.on_host ? shownAttachTiles.filter((tile) => tile.key === "project")
    : bare ? shownAttachTiles.filter((tile) => tile.key !== "project").map((tile) => tile.untested ? tile : { ...tile, untested: "mobile.tabby.attach" })
    : shownAttachTiles;
  const desktopOptions: SheetOption[] = (desktopImages ?? []).map((image) => ({
    key: image.id,
    label: image.name,
    description: desktopImageDescription(image),
    current: false,
  }));
  /** The hidden inputs the sheet's tiles open. */
  const attachInputs = <>
            <input ref={fileInput} type="file" accept={ANY_FILE_ACCEPT} multiple hidden aria-hidden="true" tabIndex={-1} data-testid="inbox-file-input" onChange={(event) => { attachFromPhone(event.target.files); event.target.value = ""; }} />
            <input ref={galleryInput} type="file" accept="image/*,video/*" multiple hidden aria-hidden="true" tabIndex={-1} data-testid="inbox-gallery-input" onChange={(event) => { attachFromPhone(event.target.files); event.target.value = ""; }} />
            <input ref={cameraInput} type="file" accept="image/*" capture="environment" hidden aria-hidden="true" tabIndex={-1} data-testid="inbox-camera-input" onChange={(event) => { attachFromPhone(event.target.files); event.target.value = ""; }} />
          </>;
  const attachSheetView = addSheet && <AttachSheet
      title={t("mobile.add.title")}
      tiles={attachTiles}
      onPick={pickAdd}
      onClose={() => setAddSheet(false)}
    />;
  const desktopSheetView = desktopSheet && <OptionSheet
      title={t("mobile.add.desktop")}
      note={desktopFailure
        ? { text: t(desktopFailure), error: true }
        : desktopImages?.length ? { text: t("mobile.desktopImages.pick") } : undefined}
      options={desktopOptions}
      waiting={desktopImages === null
        ? t("mobile.desktopImages.looking")
        : t(desktopFailure ? "mobile.desktopImages.retry" : "mobile.desktopImages.none")}
      busy={false}
      onPick={attachFromDesktop}
      onClose={() => setDesktopSheet(false)}
    />;
  return {
    addSheet, setAddSheet, desktopSheet, attachToAnswer, dismissUpload, attachInputs,
    scannerView: scanner.view, attachSheetView, desktopSheetView,
  };
}
