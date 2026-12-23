# 18 Mail, calendar and contacts — full threat reanalysis 2026-12-23

Tree: `develop` at `cdc8abfad`, clean. Paths below are relative to the repository;
`M/` = `src-tauri/src/services/mail/`, `C/` = `src-tauri/src/services/calendar/`.
Crate paths are relative to the cargo registry source folder.

## Coverage

**Files read whole:** `M/mail_sanitize.rs`, `mail_engine.rs`, `mail_store.rs`, `mail_crypto.rs`,
`mail_thunderbird.rs`, `mail_reader.rs`, `mail_filters.rs`, `mail_contacts.rs`, `mail_attach.rs`,
`mail_authres.rs`, `mail_complete.rs`, `mail_rekey.rs`; without their tests `mail_pgp.rs`, `mail_ai.rs`,
`commands/mail.rs`; `services/root_mcp/root_mcp_mail.rs`; `mobile_control/inbox.rs` (no tests),
`mobile_control/alarms.rs`, `mobile_control/host/server_bridge/mail.rs`; `commands/inbox_download.rs`,
`calendar.rs`, `caldav.rs`, `shared_calendar.rs`; `C/caldav.rs` (no tests), `calendar_store.rs`,
`calendar_alarms.rs`, `calendar_recurrence.rs` (no tests); `services/server/shared_calendar.rs`;
`src-gateway/src/calendars.rs`, `cal_wire.rs`; `src/lib/mail.ts`, `src/stores/mail.ts`;
`src/components/mail/` MailMessageView, MailComposeDialog, MailAttachmentPreview, MailAiMessageActions,
MailPdfPreview, MailKeysDialog; `src/lib/calendar/` ics, recurrence, alarms, conference, caldav,
caldavPush; `src/stores/calendar/importIcs.ts`, `caldav.ts` (to the uninstaller); `CalDavSyncHost.tsx`,
`AlarmPopup.tsx`; `docs/context/mail_ai.md`, `mail_encryption.md`.

**Read in part:** `M/mail_crypt.rs` (60–836), `mobile_control/outbox.rs` (1–560),
`root_mcp/root_mcp_import.rs` (code), `root_mcp.rs` (calendar views, `occurrences`, `calendar_list`),
`schema/calendar.rs`, `browser_engine.rs` (`fetch_raw`, `fetch_ics`),
`server_bridge/alerts.rs`, `src/lib/calendar/{icsSafety,calendarTime}.ts`,
`src/lib/{mailContacts,mailFilters}.ts`, `src/stores/calendar/{alarms,calendar}.ts`, `CalendarPane.tsx`,
`MailRecipientField.tsx`, `MobileBridgeHost.tsx` (mail part), `RootReviewStrip.tsx`,
phone `Mail.tsx` (by search only). Crates: mail-parser 0.11.9 (`message.rs`, `mime.rs`),
imap-proto 0.16.7 (`body_structure.rs`, `rfc3501`), async-imap 0.11.3 (`imap_stream.rs`),
roxmltree 0.20.0 (tokenizer), rPGP 0.23.0 (parts).

**Not read (and why; time went to the parsers):** `services/calendar/todo_board.rs`,
`schema/mail.rs`, `schema/caldav.rs`, `stores/calendar/arrivals.ts`; `MailPane`, `MailList`,
`MailAddressBook`, `MailAccountDialog`, `MailFiltersDialog` and the other mail dialogs;
`EventDialog`, `AgendaView`, `CalendarSidebar`, `CalDavAccountDialog` beyond a search for HTML and URL
sinks (none found); phone `Calendar.tsx`; the hostile-mail integration tests; ammonia and html5ever internals.

**Synthetic checks run** (all in `work/18/`; nothing touched user state):

- `cal_check.mjs` (via `build.mjs`): the repository's own `ics`/`recurrence`/`alarms`/`icsSafety`
  modules, bundled with the translations stubbed. Results under F18-7.
- `fmtbomb.mjs`: F18-2's HTML body, run through a port of `bound_raw`, then parse5 8.0.1, which follows
  the same published tree-construction algorithm as html5ever. Not a run of ammonia itself.
- `boundary.py`, `twin.py`: arithmetic only (step counts), not runs of the Rust code.

No `cargo`, gates or app were run, so no Rust crash below was reproduced live.

## New findings

None is code execution or credential theft. Seven of the eight are denial of service or data loss from a
parser or a number that is not bounded early enough; F18-6 exposes plaintext.

### F18-1 A mail made of nested `message/rfc822` headers aborts the whole app — severity: medium — tier 2 — confidence: confirmed by code, not run — platforms: all

- A stranger sends one mail whose body repeats `Content-Type: message/rfc822` and a blank line (about 31
  bytes a level). When the user opens it, the process runs out of stack and is killed, with every terminal
  and agent tab in it. The same happens on each later open; it does not happen by itself at start
  (message tabs are not restored).
- Path: open → `commands/mail.rs` body load → `apply_crypto_at` parses the raw mail with no limits at all
  (`commands/mail.rs:722`), then `mail_engine::parse_message` → `parse_bounded` (`M/mail_engine.rs:645–655`).
  mail-parser nests one `PartType::Message` per level for unencoded parts with no depth limit
  (`message.rs:214–237`, rebuilt at `:419` and in the end-of-input unwinding); its `MAX_NESTED_ENCODED`
  covers only encoded parts. Dropping that value recurses once per level on a blocking thread (2 MiB stack).
- Why the defences miss it: `MAX_MIME_DEPTH` is checked by `check_structure` **after** the tree exists, and
  refusing the mail is what drops it. `scan_headers` looks at the first header block only. The cap of
  50 MiB allows about 1.7 million levels; 2 MiB of stack is then little more than one byte a level, so the
  overflow does not depend on the exact frame size. The smallest mail that does it was not measured. The
  test fixture is only 64 deep.
- Also reached by: attachment save and preview, the mail AI, the root MCP `mail_read`, the phone's mail
  view, and on a server the user's daemon.
- Impact: loss of the whole window and all live tabs. A stack overflow cannot be caught.
- Fix: a pre-parse byte scan in `parse_bounded`, next to `scan_headers`, that refuses more than
  `MAX_MIME_PARTS` `Content-Type:` lines or more than `MAX_MIME_DEPTH` `message/*` headers; route
  `apply_crypto_at` through `parse_bounded`. That scan also closes F18-3.

### F18-2 A 112 KB HTML mail grows to about 24 million nodes before any limit applies — severity: medium — tier 2 — confidence: confirmed (synthetic check of the algorithm; ammonia itself not run) — platforms: all

- A stranger sends HTML that opens thousands of distinct `<b id=…>` elements inside one `<p>`, then many
  short paragraphs. The HTML rules make the parser re-create every open `<b>` in each paragraph.
- Path: open → `sanitize_message_html` → `bound_raw` (`M/mail_sanitize.rs:329`, `646–681`) →
  `builder.clean(raw)` (`:361`) → `count_elements(..) > MAX_ELEMENTS` (`:373`).
- Why the defences miss it: `bound_raw` lowers its depth on **any** `</`, so `<b id=1></x><b id=2></x>…`
  never passes depth 2. The element limit and the 5 s budget are checked after the tree is built.
- Measured: 1,000 × 2,000 (29,897 bytes, 6,002 tags, depth 2, accepted by `bound_raw`) gives 2,005,002
  nodes, 623 MB resident in node. The largest shape that still passes (112,397 bytes, 19,802 tags) works
  out to 24.5 million nodes, by the same product; it was not run. In Rust that is several gigabytes.
- Impact: memory exhaustion on opening one mail; the system may kill the app or something else. The reader
  tab uses the same sanitizer, so a web page can do it too (`browser_engine.rs:936`).
- Fix: in `bound_raw`, let a close tag lower the depth only if an element of that name is open (a count per
  name). The unclosed formatting elements then reach `MAX_NESTING` and the body is cut.

### F18-3 Unmatched multipart boundaries make mail parsing quadratic — severity: low — tier 2 — confidence: confirmed by code; time computed, not measured — platforms: all

- A mail with many small parts, each declaring `multipart/*` with a boundary that never occurs, makes the
  parser scan to the end of the mail once per part.
- Path: `seek_next_part` scans to the end and rewinds (mail-parser `mime.rs:12–30`), called for each part
  (`message.rs:160–194`). `MAX_MIME_PARTS` is checked only afterwards (`M/mail_engine.rs:652`).
- Size: about 1.2e10 bytes scanned for a 1 MiB mail, 4.7e12 for 20 MiB: more than an hour of one core at
  1 GB/s. The work sits on a blocking thread and cannot be cancelled; each reopen starts another.
- Impact: one core busy per open and a message that never loads; the rest of the app keeps working.
- Fix: the part-header count of F18-1's pre-parse scan.

### F18-4 A reset IMAP folder makes delete, move and flag act on a different message — severity: low — tier: needs a server-side reset — confidence: confirmed by code — platforms: all

- IMAP lets a server renumber a folder and say so with a new `UIDVALIDITY` (a restored or re-created
  mailbox). The app never reads that value, so its stored numbers then point at other messages.
- Path: `UIDVALIDITY` appears nowhere in `src-tauri/src` except two comments and one test comment; it was
  planned (`docs/mail_client_plan_b.md:961`). Flag, move and purge send the stored UID
  (`M/mail_engine.rs:2005`, `2162`, `2174` `UID EXPUNGE`). When a new message takes an old id,
  `upsert_header` updates the row in place (`M/mail_store.rs:1149–1262`) and keeps the cached body,
  attachments, Urgent/Important mark and agent mark of the old one.
- Impact: until the folder is synced again, "delete permanently" can remove the wrong message for good.
  After it, a header can show another message's body, and "share with agents" can apply to a message the
  user never marked. A hostile server gains little (it owns the mail); a restored mailbox loses data.
- Fix: store `UIDVALIDITY` per folder; on a change drop that folder's rows, bodies and marks before syncing,
  and compare it on `SELECT` before any write. Clear the caches when an id's `Message-ID` changes.

### F18-5 A hostile mail server can abort the app before login — severity: low — tier 0 for whoever controls the server — confidence: confirmed by code, not run — platforms: all

- The mail server (or whoever took it over) answers with a deeply nested `BODYSTRUCTURE`; the app runs out
  of stack. This needs no open message: the background check is enough, and it repeats at each check.
- Path: `ImapStream::decode` parses every response → `* n FETCH (` attributes (imap-proto
  `rfc3501/mod.rs:568–594`, `689–696`) → `body` → `body_type_multipart` → `body`, with no depth limit
  (`body_structure.rs:143–154`, `240–312`), on an async worker. The app never asks for `BODYSTRUCTURE`, but
  an unrequested one is parsed too. A response is buffered up to 512 MiB, header literals included, so the
  app's own size caps do not apply there.
- Why the defences miss it: TLS and the certificate check prove which server it is, not that it is honest.
- Fix: wrap the stream handed to async-imap in a reader that refuses a response line nested more than about
  100 brackets deep, or larger than `MAX_MESSAGE_BYTES` plus a margin; report the missing limit upstream.

### F18-6 Answering an encrypted mail from the phone sends its decrypted text back in clear — severity: medium — tier 2 plus one phone reply — confidence: confirmed by code — platforms: all, with "reply from the phone" on (off by default)

- The desktop composer warns when a reply quotes decrypted text and is not encrypted. The phone path quotes
  the same text and always sends in clear, without a word. An attacker who holds a ciphertext meant for the
  user can put it in a mail of their own; if the user answers from the phone, the plaintext goes to the
  attacker. Without any attacker, the plaintext still crosses every mail server on the way.
- Path, window: `MobileBridgeHost.tsx:2736` `mailReply` → `mailBody` → `quoted` (`:2757`) → `mailDraftSave`
  → `mailDraftSend(saved.id, …)` with no encryption options (`:2773`); `original.crypto` is never looked at.
  Path, server: `server_bridge/mail.rs` `reply()` quotes the original (`~:303`) and calls
  `mail_draft_send(.., false, false)` (`:348`).
- Why the defences miss it: the check lives only in the desktop dialog (`MailComposeDialog.tsx:187`,
  warning at `:725`). The phone's message view carries no crypto state (`mailMessage`, `:2677–2706`), so
  the user cannot know the mail was encrypted. The phone's *completion* does withhold encrypted originals,
  so the rule exists one function further on.
- Impact: the text of an encrypted mail leaves unencrypted, to the `From` address of the message answered.
- Fix: on both paths leave out the quote when `crypto.decrypted` is true, and tell the phone the message was
  encrypted.

### F18-7 A few hundred bytes of calendar data freeze the window at every start — severity: medium — tier 0 where others can write to a synced or shared calendar, else tier 2 — confidence: confirmed (synthetic check on the real modules); the sync and sharing entries by code — platforms: all

- Someone puts an event with an absurd number in it into a calendar the user has: a reminder thousands of
  years ahead, or a daily event that began in 1900. The window's own thread then counts day by day and
  stops answering. The alarm scan runs at launch, so the app freezes again after each restart until the
  event is gone from `calendar.json`.
- Entry points: CalDAV sync in the background (anyone with write access to a shared collection; a server
  that files invitations by itself); on a hosted server **any other user**, because `grant` needs no consent
  from the recipient (`src-gateway/src/calendars.rs:297–322`) and `clean_record` bounds strings but no
  numbers (`cal_wire.rs`); an `.ics` file; a subscription refresh; a root agent's `calendar_import_ics`
  after one ✓.
- Sinks:
  - Reminder lead: `parseTrigger` takes any number of days (`src/lib/calendar/ics.ts:362`); `alarmWindow`
    extends the scan window to it (`alarms.ts:124`); `expandEvent` walks that window a day at a time for
    every occurrence outside it, in effect each past event (`recurrence.ts:325`).
  - Repeat interval: any number (`ics.ts:246`), then `while (month > 12) month -= 12`
    (`recurrence.ts:191`, `230`).
  - Old daily series: up to `MAX_OCCURRENCES` = 2,000 starts, each checked against each day of the view.
- Measured (one scan or one month view):

  | Input | Time |
  |---|---|
  | normal calendar | 1 ms |
  | one reminder `-P2900000D`, 1 past event | 11.3 s |
  | the same, 5 past events | 51 s |
  | one reminder `-P35783800D` | killed after 100 s; by code it never ends, because a five-digit year cannot be parsed and the day stops advancing |
  | `INTERVAL=4294967295`, 1 event | 0.33 s per expansion |
  | 20 daily events since 1900 (2 KB) | 7.6 s per month view |
  | 100 such events (10 KB) | killed after 40 s |

- Why the defences miss it: `inspectIcs` reported nothing for any of these files, so the import does not
  even pause. The occurrence cap and the window bound the output, not the work.
- The Rust twin has the same shape: `add_days` steps single days (`schema/calendar.rs:1134–1169`), and
  `expand_event` builds a list of every day in the window (`C/calendar_recurrence.rs:453`). The phone
  sidecar runs it every 30 s with no window open (`mobile_control/alarms.rs`), and the alerts feed uses it
  (`server_bridge/alerts.rs:150`). Computed, not run: about 168 MB per event for the first row above.
- Side effect: a value that does not fit the stored type (`INTERVAL=1.5`, or above 32 bits) should make
  `caldav_apply` refuse the whole answer, so one event stops that calendar's sync. By code, not run.
- Impact: denial of service of the whole window, lasting across restarts, from someone else's event.
- Fix: clamp in one place on each side, at parse **and** when `calendar.json` or a shared record is loaded
  (`CalendarData::normalize`): whole numbers, interval at most 1,000, reminder lead at most 366 days. Compare
  the event's dates with the window instead of walking its days; use a remainder for months; start old
  series at the window. In Rust use `chrono` in `add_days`. Refuse out-of-range numbers in `clean_record`.

### F18-8 A hostile calendar server can abort the app or exhaust its memory — severity: low — tier 0 for whoever controls the server — confidence: confirmed by code, not run — platforms: all

- (a) XML nested very deeply overflows the stack. roxmltree 0.20's `parse_element` and `parse_content` call
  each other with no depth limit (`tokenizer.rs:519–625`); `parse_multistatus` (`C/caldav.rs:289`) runs on an
  async worker with bodies up to 32 MiB, at 3 bytes a level.
- (b) The 32 MiB limit is checked after the whole reply is in memory: `resp.bytes()` (`C/caldav.rs:599–603`),
  then `MAX_BODY` (`:793`). gzip and brotli decoding are on, so a small compressed reply can expand
  without bound.
- Both are reached by the background sync every 15 minutes, so the app can go down again after each start.
- Fix: read in chunks up to `MAX_BODY`, as `browser_engine::fetch_raw_from` does (`:865–880`); count tag
  depth before parsing (refuse above 64) and parse in `spawn_blocking`.

## Status of recorded gaps in this area

"Holds" means the fix was read in the code at this commit; none was run live.

| Gap | Recorded status | Status now | Evidence (file:line) |
|---|---|---|---|
| 25 cloud models behind a loopback Ollama | fixed | holds | `M/mail_ai.rs:224–241` |
| 26 CalDAV credential origin | fixed | holds | `C/caldav.rs:697–872`, `1211–1259`; `commands/caldav.rs:165`, `184–210` |
| 27 mail text to the cloud root agent | fixed | holds | `root_mcp.rs:2560–2656`; `C/calendar_store.rs:288`, `992`, `1218` |
| 31 attachment save through a swapped folder | fixed | holds | `commands/mail.rs:5014–5073` |
| 32 CalDAV edit overwritten | fixed | holds | `stores/calendar/caldav.ts` `pushDirty`, `syncCalendar`; `C/calendar_store.rs` merge |
| 33 "read mail" mark lost | fixed | holds | `root_mcp/root_mcp_mail.rs`: marked before the read |
| 34 agent draft's files changed before ✓ | fixed | holds | `M/mail_store.rs:2672`, `2727–2748` |
| 71 imported private key self-verified | fixed | holds, residuals as recorded | `M/mail_pgp.rs` import and bind; `MailKeysDialog.tsx` asks before binding |
| 72 ★ and Add from Inbox trust `From` | open, low | still open | `MailMessageView.tsx:862`; `commands/mail.rs:4610–4626` |
| 73 Thunderbird database opened soft | open, low | still open | `M/mail_thunderbird.rs`: `trusted_schema` only |
| 75 extra parts of a signed mail | fixed | holds | `M/mail_pgp.rs:1027–1116` |
| 76 Verified kept over new user IDs | fixed | holds | `M/mail_pgp.rs:1426–1466` |
| 88 revoked and expired keys | fixed | holds | `M/mail_pgp.rs:750–822`, `1610–1758` |
| 91 planted key bound in one click | fixed | holds | `M/mail_pgp.rs:488–549` |
| 148 link filter of the completion | open, low | still open | `M/mail_complete.rs:419–422` |
| hardening: NUL in mail search | open | still open | `imap_quoted` in `M/mail_engine.rs` |

## Threat-model rows that are stale, false or missing

- "**Incoming mail**" (l. 591): "Parsed in Rust with size caps everywhere" is not true. Nesting, part count
  and HTML growth are limited only after parsing (F18-1 to F18-3), and server responses not at all (F18-5).
- "**Calendar sync** (CalDAV)" (l. 592): the 32 MiB is checked after the reply is in memory, and depth is
  unlimited (F18-8). ✅ should be ⚠️.
- "**Mail message**" (l. 642): add F18-1 and F18-2. The rendering part holds (allowlist, `data-lid` links,
  `sandbox=""`, no remote content).
- "**Calendar, to-do, help docs, deck assets**" (l. 654): the only recorded gap is the deck parsers; an
  imported or synced event can stop the window too (F18-7).
- "**ICS import via the root agent**" (l. 679): the row holds as written, but ✅ hides that 96 KiB is far more
  than F18-7 needs and that the review card shows no warning for it.
- "**Root console + Tabtivity MCP**" (l. 675): does not say that an invitation the CalDAV server files itself
  is served with its links, marked only `synced`. The tool description says so (`root_mcp.rs:2159`); the row
  and gap 27's residual should too. It is the one path where a stranger's text with links reaches a cloud
  root agent with no user step.
- "**Pair a phone**" (l. 740): "encrypted originals withheld" is true for the completion only, not for the
  reply (F18-6).
- "**Browser client and fetches**" (l. 773): holds for the ICS path (`browser_engine.rs:812–883`, body capped
  while reading, first hop judged for clients).
- No row at all: shared calendars and to-do lists between users of one server (any user can put a calendar
  into another's view), and IMAP renumbering (F18-4).

## Invariants checked

- Passwords are not persisted by default → holds. CalDAV: session memory or opt-in keychain keyed by user and
  server (`commands/caldav.rs:135–154`); mail: `resolve_password`; nothing in the account files.
- Decrypted text is never stored → holds for bodies, previews and attachments (`commands/mail.rs:2925–2940`).
  It does leave through a phone reply (F18-6).
- Auto-connect never prompts → holds: background checks and syncs fail visibly; a rejected login pauses checks.
- A store never pairs `unwrap_or_default` with a write of the same file → **broken in two small places**:
  `C/calendar_alarms.rs:126–140` (fired reminders; harm: a reminder shows twice) and
  `services/server/shared_calendar.rs:128–134` with its writers (`shared-calendars.json`; harm: one unreadable
  read, then any edit, **loses the owner's kept mail and file links** of shared tasks). Use `patch_json`.
- No blocking work in sync commands → holds for the mail and calendar commands read.
- Raw ids and paths never cross the phone API → holds for mail (opaque folder and message ids).
- Attachments go into a project only through the guarded folder handle → holds.
- Agents never send mail → holds; a draft of agent origin is refused at send (`M/mail_store.rs:2727–2748`).
- Mail on by default → no connection until an account exists; opening the pane does not connect.

## Hardening notes (not vulnerabilities)

- Shared calendars: record ids are chosen by the sender, and `owner_of_event` takes the first match over all
  shared calendars (`shared_calendar.rs:272–280`). A user who sees another's record ids could share a calendar
  that repeats them; the victim's edits are then refused and a delete goes to the wrong calendar. Look the
  record up by calendar and id.
- Shared calendars: names, titles and owner texts are not stripped of direction-changing characters.
- `caldav_push` and import texts are fine, but CalDAV `displayname` is stored unstripped.
- `fetch_ics` ignores the "over the cap" flag (`browser_engine.rs:970`), so a feed above 5 MB is imported cut
  off, as if complete, and later events vanish on refresh. Return an error.
- `importIcs` writes the calendar file once per event; a large file is quadratic. Import in one write.
- `mail_contacts` unfolding and `merge_import` are quadratic on the largest accepted files.
- `mail_read` returns an uncapped link list, and gives the agent the plain-text part while the pane shows the
  HTML part, so the two can differ. Mark the reply when both exist.
- Reply-all keeps the user's own addresses among the recipients.
- `count_remote_refs` misses unusual spellings; the count is only for the banner, nothing loads either way.
- A CalDAV read redirected outside the account's origin is followed without the password (a recorded choice);
  the target may be a host on the local network, over https only.

## Second pass

**Now read whole:** `C/todo_board.rs`, `schema/mail.rs`, `schema/caldav.rs`, `stores/calendar/arrivals.ts`,
phone `Calendar.tsx`, `src/lib/linkTarget.ts`; the mail components MailPane, MailList, MailAddressBook,
MailAccountDialog, MailFiltersDialog, MailAttachmentPreview, MailPdfPreview, MailEncryptionDialog,
MailAccountMenu, MailAiSettingsDialog, MailMessageView; the calendar components EventDialog, AgendaView,
CalendarSidebar, CalendarContextMenu, CalDavAccountDialog, CalDavConflictDialog, IcsImportReviewDialog;
`src-tauri/tests/mail_hostile_message.rs` and `mail_hostile_crypto.rs`; mail-send 0.6.2 `tls.rs`,
`builder.rs`, `client.rs`; mail-builder 0.4.4 `content_type.rs`.
**Still not read:** `MailAiSettings.tsx`, `MailAgentDraftList.tsx` (a search over `components/mail` and
`components/calendar` finds no HTML or URL sink beyond the two named below), ammonia and html5ever internals.

**Checks run:** `work/18/inject.mjs` and `drop.mjs` (the repository's own `ics.ts` and `caldavPush.ts`, bundled
by `build2.mjs`). No app, cargo, network or account was used.

### Corrections to the first pass

- **F18-1, where it happens.** For a mail from a stranger: **only at open**, as reported. The background check
  fetches `(UID FLAGS RFC822.SIZE BODY.PEEK[HEADER])` (`M/mail_engine.rs:1793`, `1888`), and a header block ends
  at the first blank line, so it cannot hold a nested message. New: a **hostile or taken-over mail server** can
  put the nested message into the `BODY[HEADER]` answer; `parse_headers` runs the same unlimited parser on it
  (`:495`, `:1803`, `:1900`), and `scan_headers` stops at the first blank line. That aborts the app at receive,
  with no click, like F18-5. Not every "open" is a click: an agent's `mail_read` and a phone view load the body too.
- **F18-7, at sync or view.** The merge does not hang; the freeze comes **after the sync, without opening the
  calendar**. `AlarmPopup` is mounted in the app shell, loads the calendar and starts the scan; it runs once at
  start and then every 30 s over all events (`stores/calendar/alarms.ts:27`, `186–187`, `196`). So a hostile
  reminder stops the window at most 30 s after the sync stores it, and again at each start. Old daily series
  cost 0.7 s per 20 events in that scan and 7.6 s when the month view is opened.
- **No OAuth exists** for mail or calendar: no token, redirect or listener. `MailAuthKind::Oauth2` is a stub and
  the account dialog keeps Test and Save off for a provider that needs it.
- F18-6: the desktop composer pre-ticks Encrypt and warns when the user unticks it; it does not block the send.

**F18-1, depth and size.** One level costs about 31 bytes. The stack of the thread that drops the tree is 2 MiB
(tokio's default; no `stack_size` is set in `src-core/src/rt.rs`).

| | Levels | Mail size | Basis |
|---|---|---|---|
| certain | about 1.7 million | 50 MiB (the cap) | leaves about 1.2 bytes of stack per level |
| estimated threshold | about 4,000–14,000 | about 130–430 KB | assumes 150–500 bytes of stack per level; **not measured** (no Rust build allowed) |

### F18-9 Text inside an event can add its own lines to what the app writes to the calendar server — severity: low — tier 2, needs the opt-in "Send my changes to this server" — confidence: confirmed (synthetic check) up to the request body; the server's reaction is plausible — platforms: all

- An attacker puts an event into a shared calendar, or sends an `.ics`, whose `CONFERENCE` or `UID` value holds
  the escape `\n`. When the user later edits that event (or moves the imported one into a synced calendar), the
  app sends the attacker's extra lines to the server under the user's login.
- Path: `val()` unescapes `\n` for every property (`src/lib/calendar/ics.ts:446`), also for `CONFERENCE` (`:565`)
  and `UID` (`:589`, `:635`), which are not text values. `serializeIcs` writes both back without escaping (`:707`,
  `:743`, `:774`, `:810`) → `resourceIcs` → `caldav_push` → `PUT`. File export has the same flaw.
- Measured: `CONFERENCE:https://…/x\nORGANIZER:…\nATTENDEE\;RSVP=TRUE:mailto:…` came out as separate `ORGANIZER`
  and `ATTENDEE` lines; the same worked through `UID`. `inspectIcs` reported nothing about it.
- Why the defences miss it: titles, places and notes go through `escapeText`; these two were taken as safe. The
  link check in `conference.ts` accepts the value, because URL parsing drops line breaks.
- Impact: forged properties in the user's calendar. A server that sends invitations by itself may then mail the
  attacker's chosen addresses in the user's name.
- Fix: in `buildEvent`/`buildTask` take `UID` and `CONFERENCE` without unescaping, and in `serializeIcs` drop
  control characters from every raw value in `push`.

### F18-10 Editing a synced event removes its guests, organiser, time zone and attachments on the server — severity: medium (silent data loss; no attacker needed) — tier: normal use, needs the opt-in "Send my changes to this server" — confidence: confirmed (synthetic check) for the request body; cancellation mails plausible — platforms: all

- The user corrects a typo in the title of a meeting. The app replaces the whole server copy with the few fields
  it knows. Everything else in the event is gone for everybody who shares it.
- Path: `parseIcs` keeps a fixed set of fields → `resourceIcs` builds the body from those only
  (`src/lib/calendar/caldavPush.ts:85`) → `put_resource` sends it as the full resource (`C/caldav.rs:1517`).
- Measured: `ORGANIZER`, `ATTENDEE`, `ATTACH`, `CLASS:PRIVATE`, `TRANSP`, `SEQUENCE`, `RDATE`, `VTIMEZONE` and
  `X-` lines were all missing from the new body, and `DTSTART;TZID=…` became a time with no zone. The first
  effect of the last point is a wrong time for a guest in another zone; `CLASS:PRIVATE` lost can show a private
  event to those who share the calendar.
- Why the defences miss it: `If-Match` protects against another person's edit, not against this one. The setting's
  hint (`caldav.allowWriteHint`) does not mention it. `docs/context/caldav.md` describes the same loss for
  occurrence edits only; I found no record of it for the other fields in the threat model or `todo/`.
- Impact: lost data on a shared server. If the user is the organiser, a server that handles invitations may read
  the missing guests as a cancellation and mail them.
- Fix: keep the raw resource text at sync, and on a push change only the edited properties in it. Until then,
  refuse to push (or ask first) when the server copy holds properties the app would drop.

### F18-11 A calendar feed may be fetched without encryption, with no warning — severity: low — tier: someone on the network path — confidence: confirmed by code — platforms: all

- "Subscribe" accepts an `http://` address. Someone on the network then reads the address (feeds often carry a
  secret in it) and can replace the events, F18-7 values included.
- Path: `CalendarSidebar.tsx` `submitSubscribe` → `calendar_fetch_ics` → `fetch_ics` → `hop_allowed`
  (`browser_engine.rs`): only `Document` fetches are https-only. An `https` feed may also be redirected to
  `http` on **another** host; the same-host downgrade is blocked (`src-core/src/services/web_safety.rs:721–727`).
- Limits: it runs only on a click, never on a timer, and the app sends no password of its own. CalDAV refuses the
  same address with an explanation (`caldav.httpRefused`), so the two differ.
- Fix: refuse `http` for feeds as CalDAV does, or ask first; refuse a step from https to http on every hop.

### HTML mail path

| Step | Where | What it does |
|---|---|---|
| 1 fetch | `M/mail_engine.rs:1942`, `1963` | declared size first, then `BODY.PEEK[]`; cap 50 MiB |
| 2 decrypt | `commands/mail.rs:716–722` | first parse, **with no limits** (F18-1); at most 2 layers |
| 3 parse | `M/mail_engine.rs:501`, `644–655` | header scan, parse, then depth 32 / 512 parts, checked too late (F18-1, F18-3) |
| 4 choose body | `:502–540` | HTML only from a real `text/html` part; UTF-7 HTML is shown as text (`:617`) |
| 5 pre-cut | `M/mail_sanitize.rs:329`, `646–681` | 5 MiB, 20,000 tags, depth 64 (bypass: F18-2) |
| 6 sanitise | `:335–361` | allowlist of tags; comments out; no `script`, `style`, form, media, frame or SVG |
| 7 attributes | `:266–281`, `479–500`, `527–545` | `img` keeps `alt`, `width`, `height`, **never `src`**; a link's `href` becomes a number (`data-lid`) |
| 8 styles | `~:548–580` | property allowlist; values with `url(`, `expression(`, `@`, `\`, comments or non-ASCII are dropped |
| 9 tripwire | `src/lib/mail.ts:1280` | any script, frame, form, `on…=` or `href=` → error card, no render |
| 10 document | `:1326` | `<meta charset>`, then the CSP below, `referrer no-referrer`, own style, body |
| 11 mount | `MailMessageView.tsx:113`, `:230` | `frame.srcdoc = doc` in `<iframe sandbox="">`: empty value, so no script, form, popup, top navigation or same origin |

CSP, quoted (`src/lib/mail.ts:1231`): `default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src
'none'; object-src 'none'; frame-src 'none'; child-src 'none'; connect-src 'none'; font-src 'none'; media-src
'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'; sandbox`.

- **Remote loads by default: none, and no setting allows any.** A comment (`mail_sanitize.rs:487`) speaks of our
  own pass for `cid:` images; no such pass exists, so inline images appear only as attachments.
- **Schemes.** Images: none survive. Links kept in the list: `http https mailto ftp ftps tel sms news nntp xmpp irc
  ircs` (`:287`); others are dropped. Only `http(s)` can be opened, after a dialog with the exact address
  (`mail.ts:1457`, `1547`); `mailto:` opens the internal composer with the address only; the rest are copy-only.
- No way from a message body to script or to the network was found.

### Transport

| Client | TLS setup | Plaintext or optional STARTTLS | Certificate check can be switched off |
|---|---|---|---|
| IMAP | `M/mail_engine.rs:175–186`: rustls, TLS 1.3/1.2, `.with_platform_verifier()` | no: anything but `Tls` returns `PlaintextRefused` before connecting (`:1254`); no STARTTLS code | no |
| SMTP | `:2244–2269`: `SmtpClientBuilder::new(..).implicit_tls(true)`; mail-send builds its own connector with `build_tls_connector(false)` → `.with_platform_verifier()` | no, same refusal (`:2249`) | no: `allow_invalid_certs()` exists in the crate and is never called |
| CalDAV | `C/caldav.rs:533–540`: `.https_only(true)`, `Policy::none()`, rustls default checks | no; `http:` refused on the account and each hop | no |
| Calendar feed | `browser_engine.rs:1079–1097`: rustls default checks | **yes, `http` accepted** (F18-11) | no |

- A search for `danger_`, `accept_invalid`, `allow_invalid` and `Starttls` over `src-tauri`, `src-core` and
  `src-gateway` found only the two refusals, the stored setting, tests and source scans. No setting and no server
  answer weakens a check. The account dialog still offers STARTTLS and None; choosing one only ends in the
  refusal. Remove both.

### Sending

One sink sends mail: `mail_draft_send` (`commands/mail.rs:4262`).

| Path | What the user confirms | Limits |
|---|---|---|
| Desktop composer (`MailComposeDialog.tsx:485`) | the Send button, no second question; stops if the attachments differ from those shown | 25 MiB a mail, 20 MiB a file; no rate limit |
| Phone reply, window (`MobileBridgeHost.tsx:2773`) or server (`server_bridge/mail.rs:348`) | off by default; Send, then a second tap naming the address. **The quote and its decryption are not shown** (F18-6) | recipient fixed to the original's `From`; 16 KiB; paired phone and exact origin; no rate limit |
| Agent through the mail tools | cannot send. Drafts only; the user approves, adds suggested recipients (at most 5) and presses Send | 20 MiB a file, 25 MiB a draft, 5 files; an agent-origin draft is refused at the sink |
| Automatic replies, invitation answers | none exist in the code | — |
| Calendar server | a push can make the *server* send mail (F18-9, F18-10) | — |

Line breaks per field (`M/mail_engine.rs`, `build_outgoing`):

| Field | Handling |
|---|---|
| Subject, sender name, In-Reply-To, each Reference | CR, LF and NUL refused (`reject_header_injection`) |
| From address, To, Cc, Bcc | `validate_recipient`: one plain address, no quotes, spaces, `<` or `>`; Bcc only in the envelope |
| Message-ID | random, at the sender's domain; no host name leaves |
| Attachment name | `sanitize_attachment_name`, then quoted and escaped by mail-builder |
| Attachment type | written raw by mail-builder, but only ever set by the app's own extension table (`commands/mail.rs:4768`, `M/mail_attach.rs:282`); safe today, no check in `build_outgoing` |
| Body | dot-stuffed by mail-send, bare CR and LF included |

No header injection found. Hardening: check the attachment type in `build_outgoing`.

### Hostile-mail tests

| Pinned | Not pinned |
|---|---|
| a mixed hostile HTML body comes out inert and stays readable; a second sanitising changes nothing | nesting beyond 64 levels (F18-1) |
| dangerous schemes get no link row; mismatched, userinfo and foreign-script hosts are flagged | growth from formatting tags (F18-2) and boundary scanning (F18-3) |
| attachment names cleaned, type mismatch flagged; forged authentication results ignored; double `From` reported | a hostile server: nested `BODYSTRUCTURE` or `BODY[HEADER]` (F18-5, F18-1) |
| decrypted text goes through the same parser and sanitiser; a signature over other text is Bad; broken armour never passes | `apply_crypto_at` itself (only its pieces are called), nested encryption, a real compression bomb (the test says so) |
| text above 50 MiB refused after decryption | the phone reply (F18-6) |
| **as a known weakness:** an unclosed `<svg><title>` or similar makes the rest of the mail vanish with no "cut" note | calendar input: extreme numbers (F18-7), escaped line breaks (F18-9), fields lost on push (F18-10) |

The pinned weakness is harmless as code, but a sender can use it to hide text from the reader that the mail AI or
another program may see; show the "cut" note there too.
