# Offline files on the phone — Plan

> **Status:** plan, being built 2026-12-08. Not live-tested.

Today the phone app opens with the desktop or server down, but it can show no
file: the service worker caches only the app's shell, never `/api/`; the PDF
reader fetches with `cache: "no-store"` and holds the bytes in memory only.
What survives is a cover picture and the markup layers. This plan keeps a
sealed copy of every file the phone opens, readable from the "desktop is
down" screen.

## Fixed decisions (the user's, 2026-12-08)

1. **Every opened file is kept.** Whatever the phone's viewer
   (`OutboxViewer`, which every file open goes through: outbox, inbox, chat
   files, files library, favourites, markup) shows is kept, up to
   `MAX_INBOX_FILE` (24 MB) each, the most the sealed PDF frame takes anyway.
2. **Budget 500 MB**, least recently opened dropped first.
3. **PIN-sealed.** The phone's fingerprint unlock yields no key (a WebAuthn
   assertion is only a yes), so the PIN is the only secret there is. Saving
   needs no PIN; opening offline asks for the PIN on every offline visit,
   fingerprint or not. A copy of the browser's storage shows nothing without
   the PIN.
4. **Entry point:** an **Offline files** button on the "desktop/server is
   down" splash (`App.tsx`, `auth === "unavailable"`).
5. **The normal viewer** opens the kept file (reading and marking up). Marks
   stay in the phone's markup layer under the same key, so they are there to
   submit when the file is next opened online.

## Decided here

- **Crypto.** One ECDH P-256 key pair per phone. Each file: an ephemeral
  ECDH key pair, ECDH with the phone's public key, HKDF-SHA-256 to an
  AES-GCM-256 key, the file sealed under it. Saving uses only the public key.
  The private key is stored as PKCS#8 sealed with AES-GCM under
  PBKDF2-SHA-256(PIN, own 16-byte salt, 210 000 rounds, the lock's count),
  a different salt from the lock's verifier, so the verifier is never the key.
- **Metadata is sealed too**: name, kind, project label and file identity sit
  inside the envelope. In the clear: an id (SHA-256 of the identity, for
  replacing a file's older copy), the sealed size, and when it was kept and
  last opened (for the budget). The splash shows the count only.
- **The key pair is made at the next PIN entry**: lock set-up
  (`configureLocalUnlock`) or a PIN unlock (`unlockLocal`). A phone that only
  ever uses its fingerprint turns it on once from **This device → Offline
  files** by typing the PIN. Until there is a key pair nothing is kept:
  never plaintext at rest.
- **A new lock** (set up again with no record) makes a new key pair and drops
  every kept file, which the old key sealed. **Unpairing**
  (`forgetDeviceData`) drops the store and the key.
- **The PIN-derived key is held in memory** only while the offline-files
  screen is open; closing it or hiding the page forgets it.
- **Films and sound are not kept**: the phone's CSP allows `blob:` for
  pictures only, and they are seldom under 24 MB. Pictures, PDFs and text
  are kept.
- **Identity**: outbox `outbox/<tab|project>/<id>/<leaf>`, inbox
  `inbox/<tab>/<leaf>`, project files `files/<project>/<here|host>/<ref or
  name>`. The ref is a sealed token minted afresh per listing, so files use
  their name, size and time instead, which keeps them stable.
- **The PDF frame offline.** A sandboxed opaque-origin frame
  (`sandbox="allow-scripts"`) is never controlled by the service worker, so
  the SW cannot serve `/pdf-frame.html`. The browser's HTTP cache can: the
  phone loads `/pdf-frame.html?v=<build>`, and the host answers that
  versioned URL with `private, max-age=31536000, immutable`, as for
  `/assets/`. The frame's own scripts are already immutable `/assets/`. If
  the frame still does not come up offline, the viewer offers **Open in
  another app** (the share sheet with the file) and **Save**. To verify on
  Android Chrome and iOS Safari.
- `navigator.storage.persist()` is asked for when the first file is kept.
- A quota error drops the oldest file and tries once more, then skips.

## Steps

1. **`mobile-web/src/offline/seal.ts`**: key pair, seal, unseal, PIN wrap
   (WebCrypto only; tested under Node's webcrypto).
2. **`mobile-web/src/offline/store.ts`**: IndexedDB
   `storageDashKey("offline-files")`, stores `files` (envelopes) and `key`
   (the sealed key pair); `keepOffline`, `offlineCount`, `listOffline(key)`,
   `readOffline(key, id)`, `forgetOffline`, budget and LRU. Backend interface
   as in `thumbs.ts` so tests run on a map.
3. **Key lifecycle**: `localLock.ts` `configureLocalUnlock` → new key pair
   (and drop the old files); `unlockLocal` → make the key pair if missing.
   `forgetDeviceData` → `forgetOffline`.
4. **Capture** in `OutboxViewer`: a PDF's bytes from `useSealedPdfFrame`
   (`onBytes`), so no second download; a picture or text by one fetch once
   the view has settled (outbox and inbox pictures come from the HTTP cache).
5. **Frame URL**: `pdfFrameUrl()` with the build id in `MarkupView` and
   `thumbs.ts`; host `pdf_frame_response` sends the immutable header when
   `v` is present.
6. **Offline source**: `OutboxViewer` / `MarkupView` / `useSealedPdfFrame`
   take `offline: { bytes }`: a `blob:` URL for pictures, the bytes for text
   and PDF; Submit, Reload, Open outside, the agent pill and Print of a
   server copy are hidden.
7. **UI**: `OfflineFiles` screen (PIN, then the list newest-opened first with
   project, name, size; open, delete one, delete all), the splash button,
   the This device row (count, size, Turn on with PIN, Delete all). i18n in
   `en.ts`; `UntestedTag` rows.
8. Tests, filemap rows, gates, `backend:stale`.

## Verification (live, by the user)

On Android Chrome and an iPhone, the installed app:

1. Open a PDF an agent sent, a picture and a text file in the chat while the
   desktop runs.
2. Quit the desktop app. Reopen the phone app → "desktop is not running" →
   **Offline files (3)** → PIN → all three listed → each opens; the PDF
   renders (or offers Open in another app).
3. Mark the PDF offline; start the desktop; open the PDF online → the marks
   are there.
4. Unpair the phone → re-pair → the offline list is empty.
