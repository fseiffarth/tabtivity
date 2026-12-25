# 15 Phone sidecar front door (listening, pairing, auth, sessions, transport, request layer) — full threat reanalysis 2026-12-23

All paths below are relative to the repository root; `mc/` stands for
`src-tauri/src/services/mobile_control/`. Code read at `cdc8abfad`.

## Coverage

Files read whole (non-test code): `mc/mod.rs`, `serve.rs`, `sign_in.rs`, `store.rs`,
`deadline.rs`, `request_body.rs`, `supervise.rs`, `presence.rs`, `vpn.rs`, `auth.rs`,
`config.rs`, `limits.rs`, `linked.rs`, `alarms.rs`, `phone_origin.rs`, `admin.rs`,
`web_client.rs`, `web_client/raw.rs`, `pty_bridge.rs`, `host/mcp_sweep.rs`;
`services/server/oidc.rs`; `commands/mobile_control.rs`, `commands/mobile_control/launchd.rs`;
`src/components/mobile/MobileBridgeHost.tsx` (all 3,745 lines), `AddDevice.tsx`,
`LinkedDesktops.tsx`, `PairedDeviceAccess.tsx`, `MobileAccessPicker.tsx`, `usePairedPhones.ts`,
`mobileSessionGate.tsx`, `localRuntimeChoices`; `src/lib/tailscaleServeCommand.ts`,
`linkedDesktops.ts`, `mobileVpn.ts`, `mobileDiverged.ts`; `mobile-web` `frameGuard.ts`;
`docs/context/mobile_access.md`.

Files read in part / skimmed: `mc/host.rs` (all guards, auth, pairing, upload, page, static and
router code; every handler covered by the scripted guard inventory), `mc/push.rs` (all but the tail
of `send`), `mc/discovery.rs` (1–1760, 2170–2285), `mc/scheduler.rs` (1–420), `mc/headless.rs`
(signatures), `mc/headless_board.rs` (1–140), `mc/protocol.rs` (caps and type list),
`mc/host/server_bridge.rs` (1–200), `MobileSettings.tsx` (295–520, 1030–1106),
`PhoneShareDialog.tsx` (1–150), `src/lib/mobileLocalModels.ts` (first part), `mobileChats.ts`,
`mobile-web/src/localLock.ts` (1–150), `docs/context/mobile_sidecar.md` (lines cut to 900
characters).

Not read (time): `mc/host/server_bridge/*` children, `MobileSetupGuide.tsx`,
`StayAfterQuitPrompt`, `PairedDeviceDialog`, `src/lib/mobileAgentTurns.ts`,
`mobileAlertDetail.ts`, `mobileGitDots.ts`, `mobileSubagents.ts`,
`docs/context/invariants_backend.md`. Route payloads are reviewer 16's, the PWA is reviewer 17's.

Synthetic checks run:
- `work/15/routes.py` → `work/15/routes.txt`: every route with method, handler, guards and body
  extractor (148 rows).
- `work/15/ck/cookie_ports.py`: own loopback servers on random ports, own headless Firefox with a
  throwaway profile and home (since deleted), other traffic sent to a dead proxy. Proves the
  browser half of F15-1. No Tabtivity process was contacted.

HTTP/2 (F15-4), the memory figures (F15-3) and foreground Funnel (F15-5) come from reading source
or from knowledge of the tool; none was run.

## New findings

### F15-1 The browser desktop client's admin session cookie goes to every other port on this computer — severity: medium — tier 2 — confidence: confirmed (cookie delivery run in a browser; replay read from code) — platforms: all
- With Browser access on and signed in, the user opens any page on `127.0.0.1:<other port>` in the
  same browser, for example a dev server a fenced agent started. The browser sends that server the
  Tabtivity session cookie. The agent replays it and drives the whole app as admin, which includes
  starting an unfenced program. That is a full fence escape. Another local user who holds a port
  gets the same.
- Path: `/desktop/login` sets `<slug>_desktop_session` with
  `HttpOnly; SameSite=Strict; Path=/; Max-Age` (`mc/web_client.rs:965-967`). Cookies are not scoped
  by port, and `SameSite` ignores ports. The other listener reads the `Cookie` header, then sends
  `GET /api/v1/desktop/ws` to the bridge port from a raw client with a chosen `Host`, `Origin`,
  subprotocol and the cookie. `guard` (914) and `origin_allowed` (686) check only headers the client
  picks; `authenticate` (641-645) finds the live session; the token login is always `Role::Admin`
  (953). The socket (1092) then serves `pty_spawn` and `write_file_bytes`, both class `Core`
  (`services/command_class.rs:1185`, `:512`).
- Browser check: cookie set by port A, then a cross-site jump to port B. B's first request carried
  no cookie; the page's own `fetch('/again')` and the favicon request carried it. So a link or
  redirect from any web page to `http://127.0.0.1:<agent port>/` is enough.
- Why the existing defences do not stop it: `HttpOnly` stops page script, not the receiving server.
  The exact `Origin` check stops a browser page (cross-site WebSocket use, which
  `docs/hosted_handoff.md:680-690` reasons about), not a raw client. The fence shares the host
  network, so an agent can both listen and connect. The state-dir mask hides the login token, not
  the cookie.
- Impact: the app with the user's rights, for as long as the session lives. The open page's 20 s
  ping keeps it alive, up to 12 h. "New link, retire old ones" does not end sessions
  (`web_client.rs:390-392`).
- Preconditions: Browser access is opt-in, a session is live, and the same browser visits a hostile
  loopback port. These keep it at medium.
- Suggested fix: do not let the cookie alone authenticate. At login hand the page a second random
  value (URL fragment → `sessionStorage`, which is scoped by port) and require it in the socket's
  subprotocol or first frame, with its hash held in `Session`. The shell page may keep using the
  cookie. A port in the cookie name, as the phone's has, only avoids name clashes; the cookie is
  still sent.

### F15-2 A second Serve mapping on the same machine name receives the phone's session, and a path mapping shares its origin — severity: low — tier 1 — confidence: confirmed for the check, plausible end to end — platforms: all
- If the user also serves something else through the same machine name (another HTTPS port, or a
  path such as `/app` on the phone's port), that backend is sent the phone's session cookie. On the
  same port its pages also run in the phone app's own origin.
- Path: the cookie is host-bound, not port-bound (`mc/host.rs:476-483`, set at 1082).
  `verify_serve_json` (`mc/config.rs:398-444`) requires the `/` handler to be the bridge and does
  not look at other handlers of that authority or at other ports. A backend with the cookie calls
  `127.0.0.1:<port>` directly with the expected `Origin` (`exact_origin`, 453).
- Why the existing defences do not stop it: `__Host-` rules out other hosts and paths in the cookie
  itself, not other ports. The 30 s re-check reads the root handler and Funnel only.
- Impact: what that phone may do, up to 12 h. From a path mapping, page script can also ask the
  browser to sign with the phone's stored key. A fenced agent profits only if the user serves that
  agent's port.
- Suggested fix: refuse extra handlers on the phone's own authority in `verify_serve_json`; show a
  warning in Settings → Mobile for other HTTPS ports of the same name.

### F15-3 Upload bodies are held in memory before the sender is authenticated — severity: medium — tier 1 — confidence: confirmed from source, not run — platforms: all
- Anyone who can reach the bridge (a tailnet peer, any local process, a fenced agent) can send large
  bodies with no session. The phone host keeps each one in memory until the body ends.
- Path: `inbox_upload` (`mc/host.rs:7460`), `project_inbox_upload` (7497), `global_inbox_upload`
  (7561) and `markup_submit` (8334) take `body: Bytes`; the extractor reads the whole body before
  the handler's first line, `authenticate`. Limits: 24 MiB for the inbox routes (router
  10123-10137, `mc/inbox.rs:43`), 4 MiB for markup. 256 connections (`mc/limits.rs:58`) × 24 MiB is
  about 6 GiB.
- Why the existing defences do not stop it: the connection cap and the 120 s body window bound it,
  not prevent it, and the window covers only a connection's first request (`limits.rs:26-33`). One
  answered `GET /healthz` first, and the next body may stall for up to 5 min per byte.
  `limits.rs:21-24` states that the body is read first; the threat model does not. Gap 96's fix
  covers only the streamed project upload, which does check first (`host.rs:9548-9570`).
- Impact: the phone host, or the whole desktop session, runs out of memory. No data is exposed.
- Suggested fix: authenticate and check the origin before the body, either as a `route_layer` on
  these routes or as a `FromRequestParts` extractor placed before `Bytes`. `project_files_upload`
  already has the right order.

### F15-4 Cleartext HTTP/2 is accepted on the loopback port and bypasses the connection limits — severity: low — tier 0 — confidence: confirmed from source, not run — platforms: all
- A local process, including a fenced agent, can speak HTTP/2 to the bridge. The header and body
  deadlines then stop applying, and one connection carries up to 200 requests at once.
- Path: `reqwest` is built with `http2` (`src-tauri/Cargo.toml:382-388`), which turns on
  `hyper-util/http2` for the whole build (one `hyper-util`, one `hyper` in `Cargo.lock`).
  `axum::serve` (`mc/host.rs:10406`, `10536`) uses hyper-util's auto builder, which switches on the
  HTTP/2 preface. The preface contains `\r\n\r\n`, so `HeaderEnd` (`limits.rs:132`) reads it as the
  end of the headers, and the server's own SETTINGS frame moves the connection to `Answered` (188,
  241). hyper's default is 200 streams per connection.
- Why the existing defences do not stop it: `limits.rs` counts connections and assumes one request at
  a time.
- Impact: multiplies F15-3 to roughly 4.7 GiB per connection. Not reachable through Tailscale Serve,
  which speaks HTTP/1.1 to an `http://` target.
- Suggested fix: refuse a connection whose first bytes are the HTTP/2 preface in `GuardedStream`.

### F15-5 The Funnel check does not see a foreground Funnel — severity: low — tier 4 — confidence: plausible (rests on the tool's config format, not checked here) — platforms: all
- `tailscale funnel <port>` without `--bg` keeps its mapping in a per-session `Foreground` section.
  A user who runs it for the bridge port on another public port exposes the front door to the
  internet and the host does not notice.
- Path: `funnel_exposure` (`mc/config.rs:357-389`) and `verify_serve_json` (398-444) read only the
  top-level `AllowFunnel`, `Web` and `TCP`. The word `Foreground` appears nowhere in the backend.
- Impact: pairing, login and F15-3 become reachable from the internet. Authentication still holds.
- Suggested fix: run the same walk over each object under `Foreground`. First capture a real status
  JSON to confirm the shape.

## What was tried and found closed

- **Route inventory.** 148 rows: 66 GET, 62 POST, 12 DELETE, 8 PUT. Every `/api/v1/*` route
  authenticates except pair, challenge and login (exact `Origin`, rate limits) and logout (exact
  `Origin`). Every non-GET route reaches `exact_origin`, `mutation_guard` or `upload_scope`. Five
  rows the script flags are `upload_scope` routes, which do both checks (read by hand). Reachable
  without a session by design: `/healthz`, the static phone app, `/desktop`, `/desktop/login`,
  `/desktop/logout`, `/desktop/assets/*`, `/content/{ticket}` (a 32-byte ticket).
- **Admin and dangerous classes.** Pairing codes, revoke, forget all, section and shell switches
  exist only on the admin socket (0600 plus peer uid; Windows: owner-only pipe plus token). No phone
  route reaches them, so one phone cannot pair another or keep access after revoke. Revoke drops
  sessions, challenges, push and vault wrap (`mc/auth.rs:913-939`).
- **Pairing.** 8 random digits, 5 min, 5 tries, 10 a minute, constant-time compare. The QR carries
  the code in the URL fragment (`AddDevice.tsx:27-29`).
- **DNS rebinding.** Phone cookies are host-bound and writes need the exact `Origin`; the desktop
  client refuses a non-loopback `Host`.
- **Push as a request forger.** Vendor host allowlist checked at subscribe and at send, no
  redirects, encrypted payload.
- **Static serving.** The phone app comes from a compiled-in table; the desktop bundle is opened
  no-follow with checked relative paths.
- **Bridge error text.** The window's `String(error)` messages stop at the sidecar at the call sites
  read; those forward only `code` (e.g. `mc/host.rs:2109-2117`, `2498-2500`, `2829-2836`).
- **OIDC sign-in.** Answers `not-a-server` on a desktop before doing anything.

## Status of recorded gaps in this area

| Gap | Recorded status | Status now | Evidence (file:line) |
|---|---|---|---|
| 59 | Fixed | Holds for background mappings; "every Serve mapping" is too strong if F15-5 is right | `mc/config.rs:357-389` |
| 65 | Fixed | Holds: switch read per request, repeated by the window | `mc/discovery.rs` `desktop_images_open` |
| 66 | Open, holding | Holds: all 82 non-GET rows guarded. A test covers a hand-kept list of GETs; I found no test that every write route checks `Origin` | `work/15/routes.txt`; `mc/host/tests.rs:597` |
| 67 | Open | Unchanged by design | model row 646 |
| 68 | Open | Open on the desktop. Only the server's tab code reads `hostSession` | `mc/host/server_bridge/tabs.rs:33` |
| 70 | Open | Unchanged; no `Clear-Site-Data` anywhere | `mc/host.rs` `INBOX_FILE_CACHE` |
| 96 | Fixed | Holds for the project upload; the inbox and markup routes have the related F15-3 | `mc/host.rs:9548-9570` |
| 165 | Fixed | The PIN is a phone-side lock only; the sidecar never sees it. PRF wrapping left to reviewer 17 | `mobile-web/src/localLock.ts` |
| 184 | Open | Unchanged: the page policy still cannot stop navigation | `mc/host.rs:8148-8151` |
| 185 | Open | Not re-timed; the file has no commit since 2026-12-20 in the log read | `mobile-web/src/htmlPage.ts` |
| 69, 112–114, 167, 171–174, 177–183 | — | Not re-checked here: they fall in other reviewers' files | — |

## Threat-model rows that are stale, false or missing

- "**Browser desktop client** (`/desktop/*` …" (line 588): "whoever holds a web session" is right,
  but the row treats the token file and link as the only way in. The cookie also reaches every other
  loopback port (F15-1). The residual should say so, and that a new link does not end sessions.
- "**Phone bridge** (Tabtivity Mobile)" (line 585): "256-connection cap, 15 s header deadline" omits
  that bodies are read before authentication (F15-3), that HTTP/2 skips the deadlines (F15-4), and
  that any local process can hold all 256 slots and keep the phone out. Row 590 records that last
  residual for the API proxy.
- Same row: "refuses to start if Funnel exposes it" needs F15-5's caveat, and other Serve mappings on
  the same name have no row (F15-2).
- Gap 66 counts 70 write handlers; the router now has 82 non-GET rows.

## Invariants checked

- "raw project ids, paths, commands, tmux targets never cross the browser API" → holds in the code
  read; ids are HMAC-derived, bridge errors cross as codes. Payloads are reviewer 16's.
- Root, assistant, shell, mail, desktop-picture and local-model switches repeated by the window →
  holds in `MobileBridgeHost.tsx` (`mobileScope`, `mobileRootScope`, `create`, `connectVpnInTerminal`).
- "Remote/VPN auto-connect must never prompt" → holds: a phone connect is silent or opens a
  root-console tab (`src/lib/mobileVpn.ts`).
- Agent home and fence for headless starts → `host_session: false` set explicitly
  (`mc/headless.rs:1102`, `:1151`).
- Persisted secrets → session tokens are in memory only; device store and login token are private
  files. The Windows store has no permission check, which is documented.

## Hardening notes (not vulnerabilities)

- Any web page can send ten `GET http://127.0.0.1:<port>/desktop/login` a minute and lock browser
  sign-in (`mc/web_client.rs:938`). Live sessions are unaffected.
- Any peer can burn a pairing code with five wrong guesses, or fill the global pairing bucket.
- Turning Browser access off takes effect only when the host restarts (its help text says so), and
  nothing on the desktop ends all browser sessions at once except stopping the host.
- `pair`, `challenge`, `login` and `open_ticket` parse JSON before the origin check.
- A device name keeps control and bidi characters (`mc/auth.rs:61-67`). There is no cap on paired
  devices or on browser sessions.
- The sign-in callback relay refuses the bridge port but not the content port next to it
  (`mc/sign_in.rs:465`).
- If `projects.json` becomes unreadable, the catalog keeps serving the last good copy, so a
  narrowing made at that moment is not applied.
- `GET /api/v1/clis?refresh=1` and `GET …/status?refresh=1` have side effects; a same-site page can
  trigger them but not read the answer.
- The browser client's sign-in page text is garbled ("There is the token the link is signed with").

## Second pass

Read-only as before, still at `cdc8abfad`. No build, no test run, no contact with the app.

### Coverage update (replaces "read in part" and "not read" above)

Now read whole, non-test code: `mc/host.rs`, `mc/host/server_bridge.rs` and its children
(`alerts`, `helpers`, `launch`, `mail`, `tabs`, `turns`), `mc/host/board.rs`, `mc/host/decks.rs`,
`mc/host/markup_objects.rs`, `mc/discovery.rs`, `mc/scheduler.rs`, `mc/headless.rs`,
`mc/headless_board.rs`, `mc/protocol.rs`, `mc/push.rs` (tests too), `MobileSetupGuide.tsx`,
`StayAfterQuitPrompt.tsx`, `PairedDeviceDialog.tsx`, `PhoneHereMark.tsx`, `PhoneShareDialog.tsx`,
`src/lib/mobileAgentTurns.ts`, `mobileAlertDetail.ts`, `mobileGitDots.ts`, `mobileSubagents.ts`,
`docs/context/invariants_backend.md`.

Still partial: `MobileSettings.tsx` (295–522, 640–700, 795–835, 1028–1106 of 1,106 lines),
`src/lib/mobileLocalModels.ts` (1–60 plus its `invoke` and error lines). Test files
`host/tests.rs`, `discovery/tests.rs`, `protocol/tests.rs` were searched, not read whole.

### New finding

### F15-6 Lock down and Revoke need a host that answers; with it stopped or stuck the lost phone stays paired — severity: low — tier 4 — confidence: confirmed from source, not run — platforms: all
- A phone is lost while the Mobile host is stopped, or runs but does not answer its admin socket.
  The user goes to lock it out. Nothing is revoked, and the phone works again at the host's next
  normal start.
- Path: `mobile_host_status` reports `running: false` for any admin call that fails or times out
  (`src-tauri/src/commands/mobile_control.rs:514-516`). Both **Lock down now** buttons are disabled
  then (`src/components/mobile/MobileSettings.tsx:682`, `src/components/header/MobileIndicator.tsx:438`),
  and Settings gives the reason "The host is already stopped" (`en.ts:2350`). If the host gets stuck
  after the last status poll, the click runs `forget_all` first (`MobileSettings.tsx:501`,
  `MobileIndicator.tsx` `lockDownNow`), that call throws, and the steps that switch Mobile off and
  stop the service are never reached. The device list is changed only by the sidecar
  (`mc/admin.rs:243`, `mc/auth.rs:941`); the desktop has no offline way to clear it.
- Why the existing defences do not stop it: `disable_host_service` is written to work with a dead
  socket (its own comment, `commands/mobile_control.rs:850-852`), but Lock down reaches it last. The
  message "Lockdown was only partially completed" is shown even when nothing was completed.
- Impact: a false sense of having revoked. Turning Mobile off with the main switch does stop the
  host, but pairings survive that too, so turning it on again readmits the phone. Removing the phone
  from the tailnet, which the help page also asks for, closes it.
- Suggested fix: stop the service first, then clear `devices.json`, sessions, push records and
  `host.key` from the desktop when the sidecar does not answer; keep the buttons enabled while any
  phone is paired.

Everything else read in this pass gave no finding.

### Origin check on writes: what is tested and what is only read

**No test walks every non-GET route.** `every_data_route_refuses_an_unauthenticated_request`
(`mc/host/tests.rs:597`) walks a hand-kept list of GETs (399) and tests the session, not the origin.
`mutating_routes_require_the_exact_serve_origin` (4959) tests three routes. Other tests send a
foreign origin to single routes. In all, 34 of the 82 non-GET routes have a test that sends a wrong
`Origin` and expects 403. For the other 48 I confirmed the check only by reading the handler:

- Sign-in: `POST /pair`, `POST /auth/session`, `DELETE /auth/session`.
- Host-wide: `POST /todo`, `POST /calendar`, `DELETE /push`, `POST /vpn`, `POST /mail/…/reply`,
  `POST /secrets/{enrol, unlock, unlock/finish, challenge, repin, setup, recover, recovery-code}`.
- Projects: `POST …/activate`, `…/tabs/reopen`, `…/tabs/archived/{id}/restore`, `…/diverged/preview`,
  `…/prompts/{id}/send`; `PUT` and `DELETE …/prompts/{id}`; `POST` and `DELETE …/files/folder`;
  `DELETE …/outbox`, `…/outbox/{name}`; `POST …/markups/{id}/{finish, rounds/{round}, answer, dismiss}`.
- Tabs: `POST …/{archive, prompt, held, undo-clear, resume-chat, worktree, location, model-rows,
  assistant-model, markup/dismiss}`; `PUT …/color`, `…/held/{id}`, `…/schedules/{id}`;
  `DELETE …/schedules/{id}`, `…/inbox/{name}`, `…/outbox`, `…/outbox/{name}`.

(All under `/api/v1`.) None lacks the check today. Many call `exact_origin` by hand instead of
`mutation_guard` (`mc/host.rs:6392`), so a new route can omit it with every test green. Suggested:
one test over a list of all non-GET routes, plus a source scan that a route in the router is on it.
The cookie is `SameSite=Strict`, so a missing check would matter mainly for another port or service
on the same machine name (F15-2).

### F15-1: evidence as asked

- Attributes as set, `mc/web_client.rs:965-967`:
  `format!("{}={token}; HttpOnly; SameSite=Strict; Path=/; Max-Age={max_age}", crate::brand::DESKTOP_SESSION_COOKIE)`.
  `max_age` is `auth::SESSION_MAX`, 12 h. There is no `Secure`, no `Domain`, no `__Host-` prefix.
- The replay, from any program that can open a loopback socket:
  `GET /api/v1/desktop/ws` to `127.0.0.1:<bridge port>` with a WebSocket upgrade,
  `Host: 127.0.0.1:<bridge port>`, `Origin: http://127.0.0.1:<bridge port>`, the desktop
  subprotocol, and `Cookie: <slug>_desktop_session=<token>`.
- Checks it passes: `guard` (914; client on, loopback `Host`), `origin_allowed` (686; `Origin`
  equals the loopback host), the subprotocol match (1092–1113), and `authenticate` (641–645), whose
  single-user branch is `session_cookie(headers)?` then `sessions.touch(&token)?`. Only the last
  depends on something secret, and that is the leaked value. Peer address, user agent or a second
  secret are not consulted.
- What would refute it: a browser that does not send the cookie to another loopback port; a further
  secret or peer check on the socket that I missed; or the replay being refused when run. **The
  browser half was run (own servers only); the replay half was not.** Someone who may start a test
  host should run it once before the finding is treated as proven end to end. "Confirmed" above
  covers the delivery and the reading, not a live replay.

### F15-3: evidence as asked, and a wider list

- Order in the handler, `mc/host.rs:7460`:
  `async fn inbox_upload(State(state), headers: HeaderMap, Path(tab_id), Query(query), body: Bytes)`,
  first statement `let phone = match authenticate(&headers, &state) {…}`, then `exact_origin`.
  `Bytes` is an extractor, so the framework reads the whole body, up to the route's limit, before
  that first statement runs. The router puts no authentication layer in front: its layers are
  `no_window_to_open`, `DefaultBodyLimit`, `feature_gate` and `security_headers`
  (`mc/host.rs:10239-10247`).
- Same order in `project_inbox_upload` (7497), `global_inbox_upload` (7561), `markup_submit` (8334).
- Right order for comparison: `project_files_upload` (9570) takes `body: Body`, calls
  `upload_scope` first, then reads.
- **Correction, wider than first written.** Also buffered before the check: `deck_save`
  (`mc/host/decks.rs:64`, 4 MiB), `markup_at_save` (`mc/host/markup_objects.rs:472`, 4 MiB),
  `project_files_remarks` (`mc/host.rs:9823`, 2 MiB), `remember_model_rows` (7180, 512 KiB); every
  other write is at 64 KiB or less. A fix per route would miss these, so the layer is the better one.
- What would refute it: a run in which an unauthenticated 24 MiB body gets its 401 before the body
  is sent. Not run; memory figures are arithmetic.

### Push: which hosts, what is sent, where the keys are

- Hosts the desktop will contact: `fcm.googleapis.com`, `*.push.apple.com`,
  `*.push.services.mozilla.com`, `*.notify.windows.com`; https, default port, no user info, at most
  2,048 characters. Checked when the phone subscribes (`mc/push.rs:381`), when deliveries are
  listed (522) and again at `send` (639). Redirects are off, the timeout is 15 s, the rate is
  capped, and the response body is ignored. A phone cannot aim the desktop at another host.
- Payload: encrypted to the phone's key. Without details: kind, status, opaque ids, a keyed tag, a
  time. With details on: `project · tab` as title, and an event's time and place or the first 200
  characters of the finished prompt as body. The vendor sees the desktop's address, the timing and
  the sender key, not the text.
- Keys: `push-vapid.key` and `push.json` (endpoints and per-phone secrets) in the control
  directory, mode 0600, written atomically, mode re-checked on read on Unix. Revoke drops the
  phone's row; Lock down also replaces the key.
- Hardening only: a paired phone that knows another phone's exact endpoint can take over its row
  (387–389), which silences that phone. Endpoints are not listed to phones.

### Gaps re-checked

| Gap | In the phone's front door? | Status now |
|---|---|---|
| 69 | Phone client only | Open. `mobile-web/src/voiceInput.ts` has no commit since 2026-11-22 |
| 112 | Phone Diffs view shares the parser | Not re-timed; other reviewers |
| 113, 114, 167, 172, 173, 174, 179, 180, 183 | No: desktop, CI, model servers or dev setup | Not checked here |
| 171 | **Yes** | Open. `shell_mask.rs` is unchanged since 2026-11-19; its patterns need `name=value` without spaces, `--flag value`, a JSON field or a header name. The row names only a local-model turn's tool details; the Board now sends tab messages and claim notes through the same mask (`mc/host/board.rs` `mask`), so a `password: …` line in an agent's message to another tab reaches the phone too <!-- privacy-check: ok — prompt text or a placeholder in a finding, no credential --> |
| 177 | Phone client only | Open. The exception still does not ask whether the box holds text (`mobile-web/src/terminal/liveDialog.ts:35-38`) |
| 178 | No: login sharing | Not checked here |
| 181 | Partly: the phone reads the ticks | Holds as written. Counts and markers use only ticks that match a sent round (`services/markups.rs:431`); the raw list does cross in `phone_object` (`mc/host/markup_objects.rs:339`), without who set it |
| 182 | The phone's catalog runs the scans | Recorded as fixed 2026-12-22; not re-timed |

### Corrections to the first pass

- Row 66 above said "I found no test that every write route checks `Origin`". Now settled: there is
  none; 34 of 82 are covered one by one, 48 by reading only.
- The row for gaps 69 … 183 ("not re-checked") is replaced by the table above.
- F15-3's list of affected routes was too short (see above). Severity unchanged.
- F15-1's title word "confirmed" is limited as stated above. Severity unchanged.
- F15-2, F15-4 and F15-5 are unchanged; nothing read here bears on them.
