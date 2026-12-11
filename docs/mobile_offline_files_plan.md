# Offline files on the phone — Plan

> **Status:** built 2026-12-08; the sealing reworked 2026-12-11 (threat gap
> 165: PIN + passkey PRF, nothing kept without PRF). Not live-tested.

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
3. **Sealed under the PIN and the passkey's PRF together** (2026-12-11,
   replacing "PIN-sealed"). The PIN alone was not enough: a PIN is 4–12
   digits, and PBKDF2 at 210 000 rounds runs about 44 guesses a second per
   CPU core, so a copy of the browser's storage gave a 6-digit PIN in
   minutes (gap 165). The lock's passkey now adds a second secret through
   the WebAuthn `prf` extension, which the authenticator computes and the
   storage never holds. Offline files stay automatic, but **only where the
   passkey yields a PRF output**; a browser without it (or with no passkey)
   keeps nothing, and This device → Offline files says so. Saving needs
   neither secret; opening asks for the passkey and the PIN on every visit.
   A copy of the storage alone opens nothing: without the authenticator the
   PRF half is 256 unknown bits. What stays readable in the clear: the
   count, sizes and times of kept files, the phone's opaque id of each
   one's project, and whether it came from the project's files — and the
   browser's HTTP cache (gap 70, below).
4. **Entry point:** an **Offline files** button on the "desktop/server is
   down" splash (`App.tsx`, `auth === "unavailable"`).
5. **The normal viewer** opens the kept file (reading and marking up). Marks
   stay in the phone's markup layer under the same key, so they are there to
   submit when the file is next opened online.

## Decided here

- **Crypto.** One ECDH P-256 key pair per phone. Each file: an ephemeral
  ECDH key pair, ECDH with the phone's public key, HKDF-SHA-256 to an
  AES-GCM-256 key, the file sealed under it. Saving uses only the public key.
  The private key is stored as PKCS#8 sealed with AES-GCM (associated data:
  the credential id) under HKDF-SHA-256(PBKDF2-SHA-256(PIN, own 16-byte
  salt, 210 000 rounds) ‖ PRF, info `offline-files/v2-wrap`), where PRF is
  the lock credential's 32-byte `prf` output for a random 32-byte salt kept
  beside the wrapped key (`version: 2`). The PBKDF2 salt differs from the
  lock verifier's, so the verifier is never the key. The lock record no
  longer stores the PIN's length (it was a free hint to a copy of the
  storage); the lock screen has an Unlock button instead of auto-submit.
- **Metadata is sealed too**: name, kind, project label and file identity sit
  inside the envelope. In the clear: an id (SHA-256 of the identity, for
  replacing a file's older copy), the sealed size, and when it was kept and
  last opened (for the budget). The splash shows the count only.
- **The key pair is made where the PIN and the PRF output meet**: lock
  set-up (`configureLocalUnlock`) when the browser evaluates PRF at
  credential creation, else the first opening of **This device → Offline
  files** (passkey, then PIN, `openOfflineFiles`). Until there is a key pair
  nothing is kept, and nothing the phone keeps itself is plaintext at rest
  (the HTTP cache is another matter, gap 70).
- **Older stores**: a key pair from before 2026-12-11 (`version: 1`, the PIN
  alone) is deleted with every file it sealed the first time the store is
  touched (the next unlock, the row, the splash); the files come back as
  they are opened again, once there is a PRF-bound key pair.
- **A new lock** (set up again with no record) or a replaced passkey drops
  the key pair and every kept file. **Unpairing** (`forgetDeviceData`)
  drops the store and the key.
- **Tied to the host's list**: each kept file carries the phone's opaque id
  of its project in the clear (a file whose project the phone does not know
  is not kept). At the first host answer of a page load the phone asks the
  host about each such project: one it no longer lists to this phone
  (`project_not_found`) takes its files, one whose **Project files on the
  phone** switch is off takes the files opened through the file browser.
  A `project_not_found` met anywhere else drops that project's files too.
  An unpairing the phone never hears of still leaves the files, sealed.
- **HTTP cache (gap 70)**: the viewer's text read and the keeping read of a
  non-picture go out `cache: "no-store"`; PDFs already did. Pictures load
  through `<img>` and stay in the browser's cache under the host's own
  headers (outbox and inbox pictures a day, `immutable`); fixing that is a
  host-side header change, not made here.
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
   **Offline files (3)** → PIN → fingerprint → all three listed → each
   opens; the PDF renders (or offers Open in another app). On a browser
   without passkey PRF, This device → Offline files says Not available and
   nothing is kept.
3. Mark the PDF offline; start the desktop; open the PDF online → the marks
   are there.
4. Unpair the phone → re-pair → the offline list is empty.
