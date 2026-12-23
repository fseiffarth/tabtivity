# 03 PDF, media and data viewers, printing, Mark up — full threat reanalysis 2026-12-23

HEAD `cdc8abfad` (`develop`). Rust paths are under `src-tauri/src/`. "Confirmed" means the path was traced end to end in the source; where a check was also run, the finding says so. The app itself was never run.

## Coverage

**Read whole (non-test code)**
- PDF frontend: `src/lib/viewers/pdfLoad.ts, pdfWorkerEntry.ts, pdfPolyfills.ts, pdfRender.ts, pageModel.ts, pdfNotes.ts, pdfScrub.ts, redact.ts, pdfPrintLayout.ts, printRequest.ts, printHtmlNative.ts, printImposition.ts`; `src/components/embed/pdf/`: `pdfDoc.ts, links.ts, usePdfLinks.ts, PdfLinkDialog.tsx, usePdfForm.ts, formFields.ts, PdfFormLayer.tsx, outline.ts, usePdfOutline.ts, raster.ts, pageInk.ts, textSelection.ts, PdfTextLayer.tsx, pageText.ts, pageFingerprint.ts, usePdfPrint.ts, usePdfFind.ts, useSearchText.ts, usePdfMetadata.ts, markupPage.ts, useMarkupHost.ts, PdfMarkupAgentPanel.tsx, PdfMarkupTicks.tsx`; `src/components/printing/PrintRequests.tsx`.
- Mark up frontend: `src/lib/viewers/pdfMarkup.ts, markups.ts, markupQuestions.ts, markupQuestionPicks.ts`, `mobile-web/src/markup/anchors.ts, visibleText.ts`, `src/components/embed/imageMarks.ts`.
- Media and data: `MediaView.tsx, previewImages.ts, mediaKinds.ts, GifView.tsx, gif.ts, OdtView.tsx, odt.ts, odtArchive.ts, SqliteView.tsx, TensorBoardView.tsx, tensorboard.ts`.
- 3D: `shared/model3d/`: `threemf.ts` (the body row 655 says was never read), `preflight.ts, limits.ts, parse.ts, parseHandler.ts, parseWorker.ts, workerLockdown.ts, loaders.ts, wire.ts, rebuild.ts, serialize.ts, scene.ts, errors.ts, formats.ts, cut.ts, measure.ts, view.ts`.
- Backend: `commands/{sqlite,sheets,pdf_clip,print_html,pdf_markup,markups,print_native,print_mcp,tfevents,disk_usage}.rs`, `services/{sheet_reader,tfevents,iso9660,desktop_images}.rs`, `services/mcp/print_mcp.rs`, `services/mobile_control/{markup,markup_pdf}.rs`.

**Read in part**: `commands/fs.rs` 1540–1760 and 1800–2330, `services/fs_confine.rs` 380–760, `commands/printing.rs`, `commands/markup_mcp.rs`, `services/markups.rs`, `services/mcp/markup_mcp.rs`, `services/markup_rounds.rs` (1–1660), `duscan.rs` (1–420), `services/mobile_control/remarks.rs` (the bake call), `print.ts` (1–740, 1535–1921; the middle only by pattern search for HTML sinks), `PdfViewer.tsx` (save path), `usePdfNotes.ts` (autosave), `usePdfMarkup.ts` (rebuild trigger, call sites), `ModelView.tsx` (1–420, error card), `ImageAnnotator.tsx` (1–300), `notes.ts`, `reverseMath.ts` (bracket skip), `commands/tex.rs` (fenced entry).

**Not read**: `shared/model3d/stage.ts` (renderer; takes checked data only), `usePageTransfer.ts`, `PdfPageCanvas.tsx` beyond its canvas sizing, the other `PdfMarkup*.tsx` files, `PrintManagerPane.tsx`, `DiskUsagePane.tsx` beyond its calls, `ImageView.tsx`, `agent_storage::clear`; reason: time, or another reviewer's area. `services/root_mcp/root_mcp_mark.rs` is a tmux reattach stamp and has nothing to do with Mark up.

**Synthetic checks** (all in `work/03/`)
- `enc_make.mjs`, `enc_test.mjs`: owner-locked PDFs through the app's save steps (F03-1).
- `threemf_make.mjs`, `threemf_test.mjs`: the committed `threemf.ts`, transpiled, on a small 3MF (F03-3).
- `diff_make.py`, `diff_test.mjs`: one PDF read by pdf.js and by pdf-lib (F03-4).
- `zip_folders.py`: size arithmetic only, nothing extracted (F03-5).
- `odt_test.mjs`: the committed `odt.ts`, transpiled, under jsdom (F03-9).

## New findings

### F03-1 Saving a remark on an owner-locked PDF leaves it unreadable (corrected in the second pass) — severity: medium — tier 4 — confidence: confirmed (synthetic check) — platforms: all
- **What happens.** Many PDFs are encrypted with an empty open password: they open in any reader and only restrict printing or editing. Adding a remark to one in the desktop viewer overwrites it with a file no reader can open. No attacker is needed, but one can supply such a file. Remark autosave is on by default and runs 1.2 s after the edit, without a Save click.
- **Path.** Remark → `src/components/embed/pdf/usePdfNotes.ts:30` and `:223` (autosave) → `src/components/embed/pdf/pdfDoc.ts:749` `PDFDocument.load(bytes, { ignoreEncryption: true })` → `doc.save()` writes new objects in the clear while the trailer still says encrypted → `PdfViewer.tsx:949` `writeFileBytes(path, …)`.
- **Why defences miss it.** The only guards there are for a file that changed on disk. Nothing under `components/embed/pdf` or `lib/viewers` checks for `/Encrypt`; the phone refuses encrypted PDFs.
- **Check run.** RC4-128 and AES-128 files with an empty user password were readable before. After the same load, edit and save steps, `pdftotext` and `mutool` both failed ("corrupt object stream", no trailer).
- **Impact.** The user's file is unreadable unless a backup or git holds it, or a special tool repairs it. A rebuild (reorder, Black out, print layout: `pdfDoc.ts:780`, `pdfPrintLayout.ts:140`) uses the same flag; by reading, it copies undecrypted streams and gives garbled pages.
- **Fix.** After each `PDFDocument.load`, refuse when `doc.isEncrypted` is true, with the phone's wording. Do it before the write and before a print layout.

### F03-2 A marked PDF can exhaust the app's memory while its marked copy is made — severity: medium — tier 4 (Submit marks; the phone's Annotate) — confidence: confirmed by reading, not run — platforms: all
- **What an attacker does.** Ships a PDF of at most 24 MiB whose first page is ordinary and whose cross-reference table makes thousands of object-stream numbers point at one large stream with no filter. Marking and submitting any page starts the bake.
- **Path.** `services/mobile_control/markup.rs:809` (desktop and phone Submit) or `remarks.rs:174` → `markup_pdf.rs` `pages()` (1002), which walks every page → `resolve_ref` → `packed()` (929) → `decode()`.
- **Why defences miss it.** `decode()` charges only inflated bytes (`charge_inflated`, line 549). With no `/Filter` it returns `raw.to_vec()` uncharged. `packed()` keeps every result in `object_streams`, keyed by stream number, and never checks that the object at that offset has that number (`resolve_ref` does check). So each page costs one more copy of up to about 20 MiB. The 20 s deadline and 400,000 steps allow thousands of copies. `catch_unwind` does not help against running out of memory.
- **Impact.** The main process, or the Mobile host, is killed with every tab in it. Row 743 calls this parser "bounded".
- **Fix.** Call `charge_inflated(raw.len())` on the unfiltered branch, and refuse in `packed()` when the object number found is not `stream`.

### F03-3 A small 3MF model exhausts the window's memory — severity: medium — tier 2 (open the file) — confidence: confirmed at module level, not run in a webview — platforms: all, and the phone
- **What an attacker does.** Ships a `.3mf` holding many empty objects: `<object id="1"><mesh/></object>` and so on.
- **Path.** `ModelView.tsx` → `parseModel` → Worker → `shared/model3d/threemf.ts:724`. Each `<mesh/>` allocates two arrays of 768 four-byte elements (`Grow`, 512–516), about 6 KiB. `finishObject` (622) keeps views of them, and `state.objects.set` (633) keeps every object.
- **Why defences miss it.** The caps count triangles, vertices, unpacked XML bytes and placed copies. Nothing counts objects.
- **Check run.** 50,000 objects: a 117 KB file, 1.7 MB of XML, 246 MB of array memory at the sampled peak, in 0.3 s. By proportion, 2 million objects are a file of about 5 MB and need about 10 GB. The XML cap (512 MiB on the desktop, 128 MiB on the phone) allows about 15 and 3.8 million.
- **Impact.** The Worker shares the window's web process, so the expected result is a killed window. The 60 s limit is too late, since the memory is taken in seconds.
- **Fix.** Cap objects (10,000, like `OBJ_MAX_OBJECTS`), components and build items, and allocate `Grow` on the first push.

### F03-4 What the PDF viewer shows is not always what is copied or printed — severity: low — tier 4 — confidence: confirmed (synthetic check at library level) — platforms: all; the print case where the system prints the PDF itself (Linux, macOS)
- **What an attacker does.** Defines one object twice, the second copy outside the cross-reference table. pdf.js (screen) takes the first, pdf-lib (writer) takes the last.
- **Path and impact.**
  1. *Black out.* A page kept because it looks harmless can carry hidden text into the copy: `pdfDoc.ts:780` → `copyPages`. In the check, pdf.js showed "harmless page two" and the copied page 2 contained the text of page 1.
  2. *Print approval.* `src/lib/viewers/printRequest.ts:65–72` draws the preview with pdf.js, and line 76 lays out the same bytes with pdf-lib. An agent can so have the user approve one page and print another. The snapshot guarantee in `services/mcp/print_mcp.rs` covers the bytes, not this.
- **Not run.** By reading, layers hidden through optional content can also appear in a copy or print, because the new document has no `/OCProperties`.
- **Fix.** Re-open the output with pdf.js and compare page count and page text with the source before saving or printing. Smaller: refuse a file with a duplicate object definition outside an update section.

### F03-5 A zip of folder names fills the disk past the extraction budget — severity: low — tier 4 (double-click a `.zip`) — confidence: confirmed by reading, sizes computed — platforms: all
- **What an attacker does.** Ships entries whose names are about 32,000 nested one-letter folders each.
- **Path.** `extract_archive` (`commands/fs.rs:1561`) → `zip_budget` (1629) → `unpack_zip` (1652), which creates every path component.
- **Why defences miss it.** The budget adds up declared file sizes and counts entries. Folders cost nothing in it, and neither depth nor the number of folders is limited.
- **Impact.** About 4 bytes of archive per folder: 20 MB names some 5 million folders, about 20 GB at 4 KiB each, written past the 512 MiB meant to stay free. The tree is tens of thousands of levels deep and hard to remove. This is a leftover of gap 125, whose row says the rest is bounded.
- **Fix.** Limit depth (for example 128) and count created folders against `ZIP_MAX_ENTRIES`.

### F03-6 A FIFO as the git index blocks every Mark up round — severity: low — tier 4 (Submit with "Apply marks directly", desktop or phone) — confidence: confirmed by reading — platforms: Linux, macOS
- **What an attacker does.** A fenced agent replaces `.git/index` with a FIFO, or with a huge sparse file.
- **Path.** Submit → `mobile_control/markup.rs:887` → `services/markup_rounds.rs` `begin()` (1249) takes the process-wide `LOCK` → line 1269 `std::fs::copy(git_dir/index, …)`.
- **Why defences miss it.** The shared check that refuses a FIFO in `.git` is switched off here (`no_precheck: true`, line 413). The comment says the round vets its own files, but it vets only `info/attributes`.
- **Impact.** Submit never returns, and every later begin, settle, preview and undo waits for the same lock until the app is restarted. A sparse index is copied into the state folder with no limit.
- **Fix.** Open it through `home_io::open_regular`, copy with a size cap, and do so before taking the lock.

### F03-7 Undo round reads changed files whole — severity: low — tier 4 (Undo round) — confidence: confirmed by reading — platforms: all
- **Path.** `services/markup_rounds.rs` `here()` (923) reads a changed file with `std::fs::read`; `file_digest()` (382) reads without a cap. Both check the type first and then open by path.
- **Impact.** A sparse file of hundreds of gigabytes left where the round changed a file ends the app; a FIFO swapped in after the check blocks under the same lock as F03-6. Same class as gaps 29 and 146.
- **Fix.** `home_io::open_regular`, and compare the size with the recorded blob before reading.

### F03-8 PowerShell quoting misses the curly quotes — severity: low — tier 4 — confidence: plausible (no PowerShell here to run it) — platforms: Windows
- **What an attacker does.** Gets a printer into the user's list whose name holds U+2019, for example `X’ (command) ‘`. A network device that Windows adds by itself, or another local user, could do that.
- **Path.** Print Manager: cancel, set default, pause or test page → `commands/printing.rs` 1083–1140 → `crate::quote::powershell` (`quote.rs:16–18`) → `powershell -Command`.
- **Why defences miss it.** PowerShell accepts U+2018, U+2019, U+201A and U+201B as single quotes. The helper doubles only the ASCII one, and `check_printer_name` (168) refuses only ASCII characters. Parentheses, which are enough to run an expression, are allowed.
- **Impact.** A command runs as the user. The precondition is unusual.
- **Fix.** Double all five characters in `quote::powershell`. Its other callers (voice installers, agent session hooks, sandbox build) quote the app's own paths, where the same characters in a user name would break the script.

### F03-9 One picture referenced many times makes an ODT unopenable — severity: low — tier 2 — confidence: confirmed at module level — platforms: all
- **Path.** `src/lib/viewers/odt.ts:181–186` `renderImage` writes the picture's whole `data:` URL into the HTML for every reference; `OdtView.tsx:74` sets the result.
- **Why defences miss it.** `odtArchive.ts` caps what is unpacked at 64 MiB; the output has no cap.
- **Check run.** A 1 MB picture referenced 200 times from 13.5 KB of XML gave 200 MB of HTML. A 40 MB picture needs a few dozen references for gigabytes.
- **Impact.** The window hangs or its web process is killed. The class of gap 155.
- **Fix.** Blob URLs, one per picture, or a total output budget.

## Status of recorded gaps in this area

| Gap | Recorded status | Status now | Evidence |
|---|---|---|---|
| 24, 39 | Fixed | Holds | `services/sheet_reader.rs` (child process, limits); path confinement in `commands/sheets.rs`, `sqlite.rs:163,189` |
| 37 | Fixed | **Does not hold inside one SQL function (F03-10)**; the rest holds | `commands/sqlite.rs:69` read-only open, deadline, length limits, table allow-list |
| 41 | Fixed | Holds for pixels | `gif.ts` checks screen and frame before allocating; the frame count stays open under 155 |
| 51 | Mitigated | Holds | `pdfLoad.ts:103` `disableFontFace: true` |
| 105, 106 | Fixed | Holds; small leftover | `tensorboard.ts` budgets cover the view. Backend: number of kinds uncapped, `services/tfevents.rs:467` |
| 107 | Fixed | Holds | claim before layout, `services/mcp/print_mcp.rs` |
| 113 | Open | Open, unchanged | `print.ts:1777` 0.1 floor; no page or decoded-size limit in `printRequest.ts` |
| 124 | Fixed | Holds as stated (read) | `usePdfMarkup.ts:1658` asks for `fenced` unless Rebuild was pressed; `openTexWorkspace.ts:249` stops when no fence is available; `commands/tex.rs:1199` |
| 125 | Fixed | Holds for links, bytes and entries; not for folders | F03-5 |
| 127 | Open | Open, wider | Mark up rounds stage the live folder by path the same way, and Undo writes it back: `services/markup_rounds.rs` |
| 137 | Open | Open | `textSelection.ts:53` removes only NUL |
| 146 | Open | Open, two more reads | F03-7 |
| 152 | Open | Open | `commands/sqlite.rs:69` opens by path; no hardened handle |
| 153 | Open | Open | `mobile_control/markup.rs:533` refuses control characters only; `anchors.ts` `clean` likewise. `visibleText.ts` drops runs with no ink on the page, not invisible characters inside a visible run |
| 154 | Open | Open | `components/embed/deck/deckFonts.ts` |
| 155 | Open | Open for the PDF form fields, GIF frames, print canvases and hover pictures re-checked here; F03-3 and F03-9 are two more of its kind | `PdfFormLayer.tsx`, `gif.ts`, `print.ts:1777`, `PathLinkHint.tsx:33` |
| 159 | Fixed | Holds | `pdfScrub.ts:41`, `:67` |
| 160 | Open | Open | `commands/apps.rs:1262`, no link check |
| 172 | Open | Open | `reverseMath.ts` bracket skip from about line 222; file unchanged |
| 173 | Open | Open | `pdfScrub.ts:33–41` lacks `/AF` and FileAttachment |
| 181 | Open | Open | `services/markups.rs` `add_ticks` never checks the round against the sent rounds |
| 186, 187 | Fixed | Not re-checked | agent transcript code, not in my files |
| 126, 128–136, 138–145, 147–151, 184, 185, 188 | various | Not re-checked | not in my files |

## Threat-model rows that are stale, false or missing
- **Line 715, Print a PDF (stale).** It names PDFium in a WebView2 window on Windows. Windows has no native path now: `commands/print_native.rs:18` and `:127` return unsupported and the window prints page images. Two comments in `services/mcp/print_mcp.rs` (103, 568) still describe the old path.
- **Line 731, Extract archive (false).** The leftover is not "bounded by the zip reader": F03-5.
- **Line 743, Phone PDF remarks (false).** "Bounded" does not hold for memory: F03-2.
- **Line 655, 3D model file (stale).** The 3MF reader has now been read. Offsets, sizes, streaming inflate, cycles, depth and instances are checked; the number of objects is not (F03-3).
- **Line 706, Approve an agent print request (incomplete).** The preview and the printout come from two PDF parsers: F03-4.
- **Line 748, Black out (incomplete).** Same cause: F03-4.
- **Missing.** A row for OpenDocument text (`.odt`), one for remarks written by the desktop viewer into a PDF (F03-1), and one for the Print Manager's own actions (F03-8).

## Invariants checked
- *Project folder is attacker-controlled.* Viewer reads go through handles with a type check and a 256 MiB cap (`fs_confine.rs`), except SQLite (gap 152) and the reads in F03-6 and F03-7.
- *No HTML sink takes unescaped file text* in the viewers read: SQLite, TensorBoard, 3D, media, Mark up, forms and metadata render React text; `odt.ts` escapes text and attributes and filters link schemes; the print preview's frame runs no scripts.
- *A file cannot trigger a remote fetch.* pdf.js loads only bundled fonts, the 3D Worker has no network functions and a GLB with a `uri` is refused, ODT pictures come from the archive. PDF links open only after a dialog showing the whole address.
- *PDF scripts and XFA.* Neither is enabled; no scripting sandbox is loaded.
- *Blocking work.* The commands read here run off the main thread. `start_file_drag` is synchronous by design.
- *Git through the hardened helpers.* Mark up rounds use them, with the pre-check off (F03-6).
- *Mobile raw paths.* Mark up routes answer with references and masked codes; no raw path seen in what was read.

## Hardening notes (not vulnerabilities)
- `print_test_page` writes a fixed name in the shared temp folder with `fs::write` (`commands/printing.rs:1206–1207`); use `tempfile`.
- `check_printer_name` allows a leading `-`, and the name is passed as an argument to the print tools.
- `sqlite_tables` returns every table name with no cap; the page list and the window build one button for each.
- `services/tfevents.rs:467`: cap the number of kinds, not only the tags within a kind.
- A blacked-out copy keeps shared subset fonts, which name the characters the hidden page used.
- `detectHeadings` and `flattenOutline` can grow quadratically on a crafted PDF.
- `ImageAnnotator.tsx` `annotatedCopyPath` always gives `-annotated.png`; whether an existing file of that name is replaced without a question was not followed to the save button.

## Second pass

HEAD still `cdc8abfad`. The app was not run. Every number is marked *measured* (synthetic script in `work/03/`, Node or Python, not the app's webview) or *estimated*.

### Coverage added
Read whole: `shared/model3d/stage.ts`, `usePageTransfer.ts`, `PrintManagerPane.tsx`, `ImageView.tsx`, `PdfPageCanvas.tsx`, `DiskUsagePane.tsx`, `usePdfMarkup.ts`, `PdfMarkupLayer.tsx`, `PdfMarkupBar.tsx`, `PdfMarkupDock.tsx`, `PdfMarkupList.tsx`, `PdfMarkupModel.tsx`, `PdfMarkupPageRail.tsx`, `printerNetworkDefaults.ts`, `gif.ts` again. Read now to the end: `print.ts` 740–1535, `ImageAnnotator.tsx`, `ModelView.tsx`. Read whole too: `PdfMarkupQuestions.tsx`. Read in part: `commands/sqlite.rs` and `services/sheet_reader.rs` (non-test code re-read for the limits), `services/agent/agent_sqlite.rs`.

These files render file and agent text as React text or `textContent`. No new HTML sink was found.

### F03-1 corrected and completed
**Correction.** "Destroys the file" and "the user's file is lost" were too strong. Every reader tried refuses the result, but the encrypted page data is still in it. **Second correction:** not every encrypted PDF is affected.

**Exact steps**
1. Open an owner-locked PDF (empty open password) whose objects are not in object streams (the check used files with a classic cross-reference table).
2. Add a remark. Do nothing else. After 1.2 s the file has been overwritten (`usePdfNotes.ts:30`, `:223`, timer at 267).
3. The viewer still looks right: a silent save does not reload (`PdfViewer.tsx`, `if (!silent)`), and it keeps the new bytes as its source.
4. Close and reopen the file, or open it elsewhere: it does not open.

**Why it writes at all.** pdf.js opens the file with the empty password and says nothing. pdf-lib would stop with its encrypted-file error, but `ignoreEncryption: true` (`pdfDoc.ts:749`) turns that off. No code between there and the write looks at `isEncrypted`. `PdfViewer.tsx` checks only the modification time.

**What is written.** pdf-lib's `save()` puts most objects into new, unencrypted object streams and keeps the `/Encrypt` entry. A reader then decrypts data that was never encrypted. Page streams stay as the original ciphertext under their original numbers.

**Is the original kept?** No.
- `write_file_bytes` → `write_file_bytes_local` (`commands/fs.rs:2034`) → `write_opened` (`fs_confine.rs:702`): the existing file is rewritten in place. There is no temporary file, rename or backup. The atomic writer in `storage.rs:314` is not used.
- In memory, the silent save replaces the source bytes (`self.bytes = bytes`), so the viewer holds no original either.
- A git version is the only copy, if there is one.

**Measured** (`enc2_test.mjs`)

| Input | After the save |
|---|---|
| RC4-128, AES-128, classic table | pdf.js asks for a password that does not exist; `pdftotext` and `mutool` fail |
| AES-128, AES-256, classic table, written by another producer | pdf.js "Invalid Root reference"; `pdftotext` and `mutool` fail |
| AES-128, AES-256 with object streams | pdf-lib throws before the write; **the file is untouched** |

**Recovery, measured.** Loading a broken file with pdf-lib and saving it with `useObjectStreams: false` made the text readable again in pdf.js and `pdftotext`, in all four broken cases. An ordinary user has no such tool.

**Rating.** Stays medium: silent, on by default, and the file is unusable without a special tool. It is a data-integrity bug more than an attack.

**What would refute it.** An `isEncrypted` check I missed on this path; or the running app showing an error in step 2 or opening the file in step 4. Not run live.

**Fix.** As before, refuse on `doc.isEncrypted`. Writing through a temporary file and rename would not help here, since the bytes themselves are wrong.

### F03-10 One slow SQL function outlasts the SQLite viewer's 5 s deadline — severity: low — tier 2 (open the file) — confidence: confirmed for SQLite 3.46.1 with the same settings; the bundled SQLite was not run — platforms: all
- **What an attacker does.** Ships a 4 KB database with one view whose name sorts first, holding `instr()` over two long generated blobs. The viewer opens the first table or view by itself (`SqliteView.tsx`, `names[0]`).
- **Path.** `sqlite_page` → `sqlite_page_within` (`commands/sqlite.rs`) runs `COUNT(*)` and `SELECT *` on the view.
- **Why defences miss it.** The deadline is a progress handler that SQLite calls between its own steps. It never runs inside a function. `trusted_schema=OFF` allows `instr`, and values up to 16 MiB are allowed. Work grows with the square of the length.
- **Measured** with a 0.5 s budget: 1 MB in 0.5 MB 3.7 s, 2 MB in 1 MB 17.5 s, 4 MB in 2 MB 75.9 s, and the query *succeeded* instead of stopping. Eight calls in one row ran 26.5 s, so calls add up. **Estimated** at the 16 MiB limit: about 20 minutes per call.
- **Impact.** One backend thread at full load for hours or days. Closing the tab does not stop it, and each reopening or click adds another. The window stays usable. Gap 37 is recorded as fixed; its deadline does not hold here.
- **Fix.** Read in a child process that can be killed, as the sheet reader does. Lowering `SQLITE_LIMIT_LENGTH` only softens it: at 1 MB a call still costs about 4 s, and calls add up.
- **Same handler elsewhere.** `services/agent/agent_sqlite.rs:47` uses it with a 64 MiB limit. Its "no views" check accepts a real table with a generated column that makes the same call (measured, `sqlite_gen.py`: 3.5 s against 0.5 s). A fenced agent can write its own store. The chat's transcript reads open stores this way (`agent_transcript.rs:643`, `:746`). How many of those reads can pile up was not traced: for the agent-session reviewer.

### Other corrections
- **Gap 37:** "Holds" is wrong; see F03-10. The other parts hold (below).
- **F03-8:** the first pass said an explicit click is always needed. Once a printer is saved as a network default, `PrinterNetworkDefaultsHost.tsx:53–55` passes that name to `printSetDefault` at every launch and network change, with no click. Severity unchanged; still plausible only.
- **Gap 113:** the row says Approve lays out every copy. Opening the review already does: the agent's copy count is applied on load (`print.ts`, `iframe.onload` → `apply` → `realiseCopies`), and again after each option change. Up to 99 × pages page elements exist before the user decides.
- **Gap 155:** the link layer is one more uncapped case: one button per link annotation on each page near the view (`PdfPageCanvas.tsx`, `links.map`). Not measured.
- **`ImageAnnotator`, open question answered:** "Save copy" replaces an existing `-annotated.png` without asking. The button title names the target only. A second annotation of the same picture therefore overwrites the first. Ordinary bug, no attacker needed: ask first or number the copy.

### SQLite viewer: the questions asked
- **Read-only?** Yes: `SQLITE_OPEN_READ_ONLY` plus `query_only`. A WAL database still gets side files (gap 152).
- **Extensions?** Loading is never enabled, and `trusted_schema=OFF` limits a schema to harmless functions.
- **Triggers?** They cannot fire, because nothing is written.
- **Statement and row caps?** 5 s per command (not inside a function), 1,000 rows, 4 KiB per cell, 32 MiB per page, values and SQL 16 MiB, expression depth 1,000. Table names and columns have no cap of the viewer's own.
- **A view that runs forever?** Stopped when it loops; not stopped inside one function.
- **Sheets.** The child has no zip or XML limits of its own. It is bounded from outside: 30 s wall, 30 s CPU, 2 GiB more address space (Linux only), 224 MiB of output, 20,000 rows, 2,000,000 cells, 32 KiB per cell, 32 MiB of text.

### Every parser in this area

| Parser | Input cap | Entries or elements | Decompressed | Recursion | Runs in | Worst input and cost |
|---|---|---|---|---|---|---|
| PDF view (pdf.js) | 256 MiB | none for pages, links, fields | none | pdf.js's own | worker, painting in the window | 411 KB page: 29 s, 1.1 GB (measured earlier, gap 155) |
| PDF save, Black out, print layout (pdf-lib) | the loaded file | none | none | pdf-lib's own | window thread | 16,000 output pages 9.7 s (measured earlier, gap 113) |
| Print request review | 24 MiB | copies 99; pages none | none | — | window thread | 408 KB page: 925 MB (measured earlier, gap 113) |
| Mark up bake (`markup_pdf.rs`) | 24 MiB | 400,000 steps, 2,000,000 objects, 100,000 pages | 64 MiB each, 128 MiB total; unfiltered streams uncounted | 48; page tree 64 | backend thread, 20 s | F03-2: many copies of about 20 MiB (estimated) |
| SQLite | none (opened by path) | 1,000 rows, 32 MiB a page; tables, columns none | values 16 MiB | expression 1,000 | backend thread, 5 s | F03-10: about 20 min per call (estimated from measurements) |
| Sheets | none in the reader | 20,000 rows, 2,000,000 cells | 2 GiB address space (Linux) | none of its own | child process, 30 s | 30 s, then killed (by reading); no memory limit on macOS and Windows |
| TensorBoard | 24 MiB per read; record 16 MiB | 2,000 tags, 200,000 points a tag, 64 files; kinds none | — | 8 | backend thread | not built; many kinds grow a list (by reading) |
| GIF | 256 MiB | frames none | 256 MiB of pixels, checked before allocation | — | window thread, yields every 10 frames | 6 MB, 400,000 frames: 2.2 s, about 86 MB more memory (measured, without the yields) |
| Images | 256 MiB (hover 24 MiB) | — | none | — | webview decoder | one huge flat picture; not measured (gap 155) |
| ODT | 256 MiB | 10,000 entries | 64 MiB; HTML output none | none | window thread | F03-9: 200 MB HTML from a 1 MB picture (measured). 5,000 nested spans, 115 KB: ordinary stack error after 1.4 s (measured, jsdom) |
| 3D models | 256 MiB; text 64 MiB | 5,000,000 triangles, 10,000 zip entries; 3MF objects none | 3MF XML 512 MiB | 3MF 64, GLB 256 | Worker, 60 s | F03-3: 117 KB file, 246 MB (measured) |
| Zip extraction | none | 500,000 entries; folders none | 100 GiB, 512 MiB left free | folder depth none | backend thread | F03-5: 20 MB names about 5 million folders (estimated) |
| Audio, video | 256 MiB | — | system decoder | — | webview | not assessed; outside this code |
| Disk usage | — | 64 children a folder; 400,000 remote lines | — | scan 64, shown 12 | backend thread | hard-link set grows with the tree (by reading) |
| ISO | writer only | — | — | — | backend thread | no parser |
