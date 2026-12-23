# 01 Webview perimeter and IPC surface — full threat reanalysis 2026-12-23

HEAD `cdc8abfad`, read on Linux. No app, build, test or gate was run. Windows and macOS statements are read from code (Tauri 2.13.0, wry 0.58.2 sources in the cargo registry), not executed.

## Coverage

**Files read whole:** `src-tauri/tauri.conf.json`, `tauri.macos.conf.json`, `tauri.vulkan-loader.conf.json`, `Info.plist`, `entitlements.plist`, `capabilities/{default,browser,connect}.json`, `tests/capability_scope.rs`; `services/nav_gate.rs`, `tauri_host.rs`, `services/os_open.rs`, `win_links.rs`, `pick_grants.rs`; `commands/browser.rs`, `commands/connect.rs`, `commands/dropped_files.rs`, `platform/macos_drop.rs`, `commands/default_apps.rs`, `commands/clipboard.rs`; `src/main.tsx`, `main-web.tsx`, `main-connect.tsx`, `bootstrap.tsx`, `App.tsx`, `index.html`; `src/lib/{browser,externalLinks,openExternal,linkTarget,hardenPrototype,textSafety}.ts`, `lib/navigation/appLinks.ts`, `lib/files/droppedFiles.ts`, `lib/window/{strayDropGuard,nativeContextMenuGuard}.ts`, `lib/viewers/{markdownEnrich,printHtmlNative}.ts`; `lib/transport/{clientAdapters,browserHidden,installWeb,wsInternals,dialogAdapter,browserClipboard}.ts`; `components/common/LinkOpenHost.tsx`; `components/browser/{BrowserPane,BrowserReaderView,BrowserSecurityChip,BrowserDownloadDialog,BrowserDownloadHost,useBrowserEvents}`.

**Read in part / skimmed:** `src-tauri/src/lib.rs` (builder, plugins, setup, window creation; the handler list by script), `services/browser_engine.rs` (all but its tests), `web_safety.rs` (1–930), `services/command_class.rs` (docs and helpers; every row by script), `services/core_dispatch.rs` (non-test part), `commands/persist_lane.rs`, `commands/subwindow.rs` (1–420), `commands/presenter.rs` (1–420), `commands/apps.rs` (launch, open, drag, script run), `commands/print_html.rs`, `commands/print_native.rs` (header), `commands/terminal.rs` (`pty_spawn`, drop), `services/connect.rs` (sign-in, socket, download), `services/window_registry.rs`, `window_service.rs`, `popout_screen.rs` (heads), `stores/browser.ts` (130–480), `AppShell.tsx` (boot effects), `stores/projects.ts` (load), `TerminalView.tsx` (spawn, paste), `lib/viewers/print.ts` (frame), `format.ts` (preview), `mail.ts` (frame), `terminal/answerMarkdown.ts`, `pathCandidates.ts`, `fileTreeDrag.ts`, `terminalDrop.ts`, `docs/browser_plan_b.md` (95–215, 345–400), the matching ranges of `docs/threat_model.md`. Dependency sources: the webview, IPC, ACL, event and protocol modules of tauri, tauri-runtime-wry and wry.

**Not read (and why):** the rest of `commands/subwindow.rs`, the `subwindow/` helpers and `presenter.rs` (geometry; only full-trust windows call them), `DetachedApp`'s seed protocol beyond its entry (same trust domain on both ends), `BrowserAddressBar`/`BlockedNotice`/`StartPage`, `transport/wsClient.ts` and `bridgeSocket.ts` in detail, `CspTripwire.test.ts` and `BrowserTripwire` beyond their headers. The Markdown, ODT, notebook, CodeEditor and mermaid renderers themselves are reviewers 02–04's; only their sinks are inventoried here.

**Synthetic checks run (all in `work/01/`):**
- `classes.py`: compares the `generate_handler!` list, the class table and `commandClasses.ts`. 921 registered = 921 classed = 921 TS rows, no mismatch.
- `preview_csp.mjs`: runs the shipped `LEADING_DOCTYPE`/`FRAGMENT_HREF` expressions (read from the source) over five documents and parses the result with jsdom. Proves F01-3. It re-creates the three lines of `withPreviewGuards` around those expressions rather than importing the function.
- `harden.mjs`: transpiles and runs the shipped `hardenPrototype.ts`. Five `Object.prototype` pollution forms: the four that target it throw; `Array.prototype` stays writable.

## New findings

### F01-1 On Windows a live browsed page can frame the app itself, with the full command bridge in that frame  — severity: medium — tier 2 (after the user switched live pages on) — confidence: plausible — platforms: Windows
- A page the user opens as a live page embeds `<iframe src="http://tauri.localhost/index.html">`. The app's own frontend is served into that frame, at the app's own origin and with Tauri's bridge scripts in it, so its `invoke` calls count as local and run. The page cannot script the frame (it is cross-origin, and `src/` has no `message` listener), but it chooses the address (`?detached=`, `?present=`, `?connect=1`), can overlay it and can steer the user's clicks, typing and drops into it.
- Path:
  1. `browser_open_live` opens the page in `browser-N` (`commands/browser.rs:236-261`, window built at `:307-404`). Live pages are off by default (`schema/settings.rs:1742`) and refused on Linux.
  2. Both navigation gates (`browser.rs:341` and the `nav-gate` plugin, `lib.rs:69`) hang on wry's `add_NavigationStarting` (`wry webview2/mod.rs:788-812`). WebView2 raises that event for the top document only; frames raise `FrameNavigationStarting`, which wry never registers. So `web_safety::is_app_origin` (`web_safety.rs:715,762`) is never asked about a frame.
  3. wry registers the `http://tauri.*` interception on every webview for all source kinds, "to allow Shared Workers and iframes to work with custom protocols" (`webview2/mod.rs:1056-1078`). The app's CSP has no `frame-ancestors` (`tauri.conf.json:31`).
  4. Tauri marks its bridge scripts main-frame only (`tauri manager/webview.rs:163-230`), but on Windows wry adds them to subframes regardless (`wry lib.rs:1030`, `webview2/mod.rs:551`).
  5. An invoke from the frame carries `Origin: http://tauri.localhost`, so `is_local_url` is true and app commands skip the ACL (`tauri webview/mod.rs:2108-2263`). The app's own wrapper lets every label but `connect` through (`commands/connect.rs:81-83`), so label `browser-N` may call any of the 921 commands.
- Why the existing defences do not stop it: `capabilities/browser.json` governs plugin commands only, and its own description says a browsed page that reached a local origin could invoke every app command. The gate it names as the real barrier does not see frames on this platform.
- Impact: click and keyboard hijacking into terminals, agents, git and mail. In addition the framed main shell starts booting on its own: `AppShell` loads settings and projects (`AppShell.tsx:444-450`), `loadProjects` goes on to restore every active project's tabs (`stores/projects.ts:1495-1605`), and restoring a tab leads to `persistScope` and `pty_spawn`; a spawn under an id already in use replaces the running one (`terminal/mod.rs`, `insert_current_spawn`). Whether that boot gets as far as `pty_spawn` is **not established**: `plugin:event|listen` is refused for this label and may stop it earlier. Not rated high because of the opt-in, and because the page has no direct script access to the frame.
- Not run: no WebView2 here. A live check is one page with that iframe, opened as a live page on Windows, and a look at whether the app draws inside it.
- Suggested fix: in `window_may_call` refuse every app command for a label whose `nav_gate::gate_for` is `Gate::Own` (`browser-*` needs none), with a test beside `connect.rs:275-282`. That closes it on every platform whatever the engine does with frames. Add `frame-ancestors 'none'` to the desktop CSP, and hook `FrameNavigationStarting` next to `deny_all_permissions` (`browser.rs:272`) so the private-host and downgrade rules hold for frames too.

### F01-2 On macOS a frame inside a live page replaces the address the app shows for that window  — severity: low — tier 2 (after opting in) — confidence: plausible — platforms: macOS
- A live page frames another site and then changes its title. The app's list of live pages now names the framed site, not the page that is really open.
- Path: `on_navigation` records every allowed target as the window's address (`browser.rs:341-348` → `live_set_url`, `browser_engine.rs:490`). WKWebView asks for subframes too, and wry passes them on without a main-frame check (`wkwebview/navigation.rs`). `on_document_title_changed` then emits that address with a "secure" TLS state (`browser.rs:374-377`, `:431-453`); `BrowserPane.tsx:326-329` shows it.
- Why the existing defences do not stop it: `on_page_load` sets the right address, but only at the next page load.
- Impact: a wrong origin in the app's own chrome. The live window's title is fixed and it has no address bar, so this list is the only place the origin is shown. The recorded address also feeds the https-downgrade rule.
- Suggested fix: record the address only in `on_page_load`; let `on_navigation` only judge.

### F01-3 An HTML file can push the preview's own CSP out of force  — severity: low — tier 2 — confidence: confirmed (parser check); the network effect is not — platforms: all
- A file starting `<!--><img src="https://host/beacon"> --><!doctype html>` gets its picture into the document before the app's policy `<meta>`, which then sits in the body, where a policy `<meta>` has no effect.
- Path: `buildPreviewDoc("html")` → `withPreviewGuards` (`lib/viewers/format.ts:146-151`) inserts the policy after `LEADING_DOCTYPE` (`:133`). That expression treats `<!-->`, `<!--->` and `--!>` as still inside a comment; the HTML parser ends the comment there. `work/01/preview_csp.mjs`: in all three forms the `<meta>` lands in `<body>`, after the `<img>`. Reached from the preview (`TextView.tsx:96`) and Print (`TextView.tsx:614`).
- Why the existing defences do not stop it: this policy is the gap 62 fix, whose point was not to rely on the app's CSP being inherited by `about:srcdoc`. That inheritance and `sandbox=""` are what is left.
- Impact: none expected today beyond losing that layer: scripts stay off, and the inherited `img-src 'self' data: blob:` should still block the request. If an engine did not inherit it, opening the file would send a beacon.
- Suggested fix: do not parse the file's comments. Emit `<!doctype html>` + the policy + the file, always (a second doctype is ignored; only files that rely on quirks mode render differently), or accept a leading doctype only when nothing but whitespace precedes it. Extend `ViewerFormat.test.ts:181` with the three forms.

### F01-4 A live page can fill the disk with downloads nobody accepted  — severity: low — tier 2 (after opting in) — confidence: plausible — platforms: macOS, Windows
- A live page starts downloads by itself. Each is written into the app's quarantine folder before the user is asked, with no limit while it runs.
- Path: `on_download_requested` accepts every request (`browser.rs:498-517`); the 2 GiB cap is checked only in `on_download_finished` (`:552`). No cap in flight, per window or on the number of downloads. An endless response never finishes, so it is never judged.
- Why the existing defences do not stop it: the quarantine protects against opening a file, not against its size; it is emptied by the sweep, not while a page is writing.
- Impact: a full disk under the state directory, where the app also saves its own files. Related: downloads are matched by address (`staging()`, `browser_engine.rs:572`), so two at once from one address can be paired with the wrong token. Whether the engines ask before several automatic downloads was not checked.
- Suggested fix: refuse a request while that window has one pending or running, and cancel one whose staged file passes the cap; key the staging record by token.

## Status of recorded gaps in this area

"Holds" means the described code is still in place; none was run live.

| Gap | Recorded status | Status now | Evidence (file:line) |
|---|---|---|---|
| 21 OS default handler | Fixed, not live-verified | Holds; the check runs again on the real open, not only on `checkOnly`. Its residuals stand (check then open by path; a configured default app is not judged) | `commands/apps.rs:710-748`, `commands/projects.rs:3319`, `mobile_control.rs:250`, `sync_handoff.rs:64` |
| 38 Links / app-wide navigation gate | Fixed, not live-verified | Holds for `main`, `detached-*`, `present-*`, `connect`. "Live browser pages keep their own gate" is **not true for frames on Windows** (F01-1) | `nav_gate.rs:34-114`, `lib.rs:65-69` |
| 47 Folder copy follows links | Fixed, not live-verified | Holds as far as looked at (entry points only) | `services/tree_copy.rs:73-84` |
| 51 WebKitGTK unsandboxed | Mitigated, not fixed | Unchanged | `lib/viewers/pdfLoad.ts:103` |
| 62 Preview has no CSP | Fixed, not live-verified | The desktop CSP half holds. The preview half is **bypassable** (F01-3) | `tauri.conf.json:31`, `format.ts:121-151` |
| 65 Desktop pictures on the phone | Fixed | Holds | `mobile_control.rs:138`, `host.rs:7649,7700` |
| 114 `file://` paste into an agent box | Low, open | Unchanged since 2026-11-26: plain text is left alone, a matching `text/uri-list` is not | `lib/terminal/terminalDrop.ts:130-160` |
| 137 ESC in pasted text | Medium, open | Unchanged: NUL only is stripped, `term.paste` adds the markers around ESC as is (xterm 6.0.0) | `embed/pdf/textSelection.ts:55`, `TerminalView.tsx:1523-1536`, xterm `Clipboard.ts:21-26` |
| 139 Dropped or linked file copied to an inbox, host or tree | Low, open | Unchanged: `drop_file` follows links and takes any absolute regular file up to the inbox cap; the tree import still asks nothing about the source | `commands/terminal.rs:468-495`, `importDrop.tsx:178` |
| 160 Drag-out of a swapped link | Low, open | Unchanged: paths become URIs with no link check; Windows and macOS go through the plugin, equally unchecked | `commands/apps.rs:1262-1283`, `fileTreeDrag.ts:66-93` |
| 183 Dev server on `localhost` | Low, open, developer only | Unchanged | `tauri.conf.json:7`, `vite.config.ts:35-37`, `scripts/guard-single-instance.sh:69` |

## Threat-model rows that are stale, false or missing

- "The main window's IPC reaches the whole backend … about 760 registered" (line 520): now **921**: 690 `core`, 112 `client`, 91 `admin`, 28 `off`.
- "The same holds for every `main`, `detached-*` and `present-*` webview" (522–523): leaves out `connect`, which is held to a short list (`connect.rs:81`), and `browser-*`, which the wrapper does **not** hold. On Windows that matters (F01-1).
- "Browsed pages live in separate `browser-*` webviews whose capability grants nothing" (530): true, but it covers plugin commands only.
- "**In-app browser** | Separate webview with no IPC capability; navigation gate refuses … the app origin" (643): not for frames on Windows. The same wrong claim is in `docs/browser_plan_b.md:138` (Fact 1a: frames get no bridge scripts) and `:364` (the gate covers iframe navigations).
- "**Print a PDF** … PDFium in a script-enabled WebView2 window (Windows, `file:` spool, no IPC)" (715): that window is gone; Windows prints through the in-app preview (`commands/print_native.rs:19-25`, `nav_gate.rs:128`).
- "The preview document carries its own CSP `<meta>`, so remote sub-resources are blocked without relying on …" (626): false for the F01-3 forms.
- Missing: live-page downloads (F01-4) and what the app's chrome shows about a live window (F01-2) have no row.

Checked and still true: no asset protocol, no custom URI scheme handler, `withGlobalTauri` unset, no `remote` key in any capability; plugins are dialog, drag and notification plus two in-house ones without commands; the CSP is as quoted; the macOS permission deny applies to every webview (`lib.rs:539,980`).

## Script and HTML sinks in `src/` (inventory)

None of these takes document HTML unescaped as far as the feeder was traced; the renderers marked * are reviewers 02–04's to judge.

| Sink | Fed by |
|---|---|
| `SkillsLibraryView:710`, `MarkdownPromptField:199`, `DevTodoView:88`, `AgentMemoryDialog:58`, `NotebookView:87`, `MarkdownView:626` | `renderMarkdown`* |
| `NotebookView:109,111,126` | `highlight`* or `escapeHtml` |
| `TerminalReaderView:647,699`, `ReaderArtifactDialog:60`, `pathCandidates.ts:100` (inert template) | `answerHtml`/`promptHtml`: rebuilt from an element, class and attribute allowlist |
| `OdtView:74` | `odt.ts`* |
| `CompareView:199,801`, `CodeEditor:2920-3001` (10 overlays) | `highlight` and the editor's overlay builders* |
| `markdownEnrich.ts:59` | mermaid SVG (`strict`), then `neutralizeDiagram`* |
| `markdownEnrich.ts:64`, `print.ts:684,1056` | `escapeHtml` around fixed markup |
| `srcdoc`, `sandbox=""` | `MailMessageView:226`, `BrowserReaderView:89` (both with the mail CSP, first in the document), `TextView:98` (F01-3) |
| `srcdoc`, `allow-same-origin allow-modals` | `print.ts:727,1561`; no `allow-scripts` |

`eval`, `new Function`, `document.write`, `insertAdjacentHTML`, `createContextualFragment`, a non-constant `import()` and a window `message` listener: none in `src/`. `DOMParser` twice (`odt.ts:170`; `MobileBridgeHost.tsx:2684`, text only). `blob:` URLs carry pictures, media, SVG shown through `<img>`, or `octet-stream`; none is given an HTML or script type. In `mobile-web/`: `answerMarkdown.ts:207`, `chatLinks.ts:51`, `CodeCopy.tsx:79`; PDF frames with `allow-scripts` only (`MarkupView:3514`, `DeckPhoneView:253`), whose messaging is the phone reviewer's.

## Invariants checked

- A link reaches the browser only after the user saw its address → **holds**. `open_external_url` is invoked only in `externalLinks.ts:67,74` (ESLint rule at `eslint.config.js:58`); the nine files calling `openExternalUrl` and the `openShownUrl` callers were listed; stray anchors and refused new windows end in `LinkOpenHost`. The backend refuses non-web URLs, credentials and control characters (`commands/ssh.rs:308-319`).
- A new Tauri command has a class, with no default → **holds** (`classes.py`).
- Browser client: class first, then feature, then wrapper, model list and path confinement → **holds** (`core_dispatch.rs`, `dispatch`). `client` and `off` commands are refused by the server, not only by the shim.
- A command learns its window from the webview, never from the payload → **holds** (`tauri_host.rs`, `Ctx::from_command`; `only_connect`).
- Every app window is built with the new-window gate → **holds** (`subwindow.rs:376`, `connect.rs`, `presenter.rs`, `lib.rs`); the live window denies all (`browser.rs:373`).
- `run_script_detached` is confined to the project → **holds** (`apps.rs:876-890`).
- Local-only model-chosen or document-chosen fetches never reach private hosts → **holds** in `browser_engine.rs` (`resolve_hop`, `judge_own`, pinned addresses, no proxy).

## Hardening notes (not vulnerabilities)

- `Array.prototype`, `Function.prototype` and the rest stay writable; only `Object.prototype` is locked. That matches the documented intent.
- `clientAdapters.ts:119-124` opens any `https?://` address, including one with a user name in it, which the desktop's `web_url_to_open` refuses. The user still sees the exact address first. Reuse `chatLinkUrl`.
- `windows_script_command` (`apps.rs:1808`) hands the script path to `cmd /C`; a name with `&` and no space would be split into two commands. The user is running a project script at that point anyway.
- `connect::download_ticket` reads the answer with no size limit (`services/connect.rs`); the server is one the user paired.
- Stale comments: `browser.rs:295-299` and a doc comment in `capability_scope.rs` say wry's macOS delegate denies media capture; it grants it without a handler, and the app-level deny is what refuses. The `browser.rs` test note about a process-global IPC channel queue predates Tauri 2.13, where the queue is per webview. `nav_gate.rs` and `browser.rs` comments that the gate sees frames hold on macOS and Linux only.

## Second pass

**Now read whole** (listed as not read above): `commands/subwindow.rs` + `subwindow/platform_fit.rs` and `commands/presenter.rs` + `presenter/fullscreen.rs` (production code whole; their inline tests by name only), `DetachedApp.tsx`, the event protocol and host in `stores/detached.ts`, `BrowserAddressBar.tsx`, `BrowserBlockedNotice.tsx`, `BrowserStartPage.tsx`, `lib/transport/wsClient.ts`, `bridgeSocket.ts`, `wsInternals.ts` (the shim), `CspTripwire.test.ts`, `BrowserTripwire.test.ts`. By reading only: nothing was built or run, and neither test was executed.

### F01-5 The Connect window's command list can be walked around with an app-wide event  — severity: low — tier 2–3 — confidence: confirmed by reading; needs a script-injection bug first, and none was found — platforms: all

- What an attacker does: the Connect window shows a hosted server's data. If a script ever runs there, it sends one event that the main window takes for a popout's request to open a tab, and that tab runs a program of the attacker's choice on this computer.
- Why it counts although no injection is known: containing exactly that case is what the list is for. `connect.rs:75-77` says "script injected through server-rendered data cannot reach the rest of the desktop's IPC". That sentence is false.
- Path:
  1. `gate_connect_window` (`connect.rs:85-97`) sees app commands only. Plugin commands go by `capabilities/connect.json`, which grants `core:event:allow-emit`, `allow-emit-to` and `allow-listen`.
  2. `plugin:event|emit` is `app.emit` (`tauri-2.13.0/src/event/plugin.rs:34-40`): it reaches every window and carries no sender the listener could check.
  3. The main window listens for `detached-edit` (`stores/detached.ts`, `listenDetachedHost`) and trusts the payload. `{kind:"addToScope", scope, tab}` goes straight to `addTabToScope(edit.scope, edit.tab)`, which spreads the payload into a `TabEntry` (`stores/tabs.ts:1409`). `cmd`, `args`, `env`, `kind` and `hostSession` are the sender's.
  4. `CenterPanel.tsx:1029-1039` mounts the tabs of every loaded scope, and `TerminalView.tsx:1976-1979` calls `pty_spawn` even for a pane not shown yet. A `shell` tab is not fenced (`agent_fence.rs:226-228`).
- The shim is no barrier. It routes the page's own `emit` to the server (`wsInternals.ts`, `eventPlugin`), but Tauri's native bridge calls the global `fetch` with the `Tauri-Invoke-Key` header (`tauri-2.13.0/scripts/ipc-protocol.js:35-37`). A script that replaces `window.fetch` reads the key at the next socket frame and can then send any granted plugin command itself; the CSP allows `ipc:`.
- Second effect, `allow-listen`: the same script can listen to every broadcast. `terminal-output` is one (`terminal/mod.rs:851-866`, `ctx.emit(event, payload)`), so it reads the text of the visible local terminals, and their ids name the projects.
- Not reachable by the server's data alone: event frames from the server go to the shim's own listeners (`wsInternals.ts`, `deliver`), never to native `emit`.
- The test holds the hole open: `capability_scope.rs:179-184` accepts any `core:event:` permission.
- Fix: drop `core:event:allow-emit` and `allow-emit-to` from `connect.json`. Nothing uses them there: `BridgeSocket` needs only `listen`/`unlisten`, and `CONNECT_NATIVE_PLUGINS` is window, webview, notification. Make the test name the two allowed event permissions. For the listening half, send socket frames over a Tauri `Channel` and drop `listen` too, or correct the comment to say what remains.

### F01-1, checked again: what a `browser-*` webview can invoke

The gate, whole (`commands/connect.rs:81-83`):

```rust
pub fn window_may_call(webview: &str, command: &str) -> bool {
    webview != WINDOW || CONNECT_WINDOW_COMMANDS.contains(&command)
}
```

`WINDOW` is `"connect"`, so for `browser-7` it answers `true` to every command. Its test (`connect.rs:275-282`) asks about `main`, `detached-p1` and `connect`, never `browser-*`.

The capability files, without their descriptions:

| File | `webviews` | `local` | `permissions` |
|---|---|---|---|
| `browser.json` | `["browser-*"]` | `false` | `[]` |
| `connect.json` | `["connect"]` | unset | `core:event:allow-emit`, `-emit-to`, `-listen`, `-unlisten`; `core:window:default` and `allow-minimize`, `-maximize`, `-unmaximize`, `-toggle-maximize`, `-is-maximized`, `-close`, `-destroy`, `-start-dragging`, `-set-position`, `-set-size`, `-current-monitor`, `-set-fullscreen`; `core:webview:default`; `notification:default` |
| `default.json` | `["main","detached-*","present-*"]` | unset | `core:default`; the same `core:window:allow-*` and `core:event:allow-*`; `core:webview:allow-create-webview-window`, `-set-webview-zoom`; `dialog:default`, `drag:default`, `notification:default` |

None has a `remote` or `windows` key. `browser.json`'s own description already says a page that reaches a local origin "could invoke every app command … whatever this file says"; it relies on the navigation gate.

| | Top-level page (http/https) | Frame of the app origin inside it |
|---|---|---|
| Linux | No live window exists (`LIVE_SUPPORTED`, `browser.rs:101`) | Same |
| macOS | Nothing. The origin is remote, so app commands and plugin commands are both refused | Nothing. The frame's navigation passes through `on_navigation` and is refused; the bridge scripts are main-frame only as well |
| Windows | Nothing, same reason | **All 921 app commands**, by reading: the frame navigation is not gated, the app's files are served to it, the bridge scripts are added to frames, and its requests carry the app's origin. **No plugin command** (`event\|listen`, dialogs, windows): the ACL goes by the label |

The surrounding page cannot read into the frame (another origin). What it gets is the app's own code running there and the user's clicks on it; it does not call commands itself.

Any one of these, seen live on Windows, refutes the finding:
- WebView2 raises `NavigationStarting` for the frame, so the gate cancels it.
- The app-origin interception does not answer for a cross-site frame, or the engine blocks the frame first (mixed content, private-network rules).
- The bridge scripts are missing in the frame (`window.__TAURI_INTERNALS__` undefined).
- The frame's IPC request has a `null` or foreign `Origin`, so Tauri calls it remote.
- A framing header is present on the served document.

Check for the user, on Windows with live pages on: open a page that contains `<iframe src="http://tauri.localhost/index.html">` as a live page. If the frame stays empty, F01-1 is refuted. If the app draws in it, it stands. Severity stays **medium, plausible**.

### `client`-class commands: which take a path, address or program without their own limits

All 112 were gone through by signature; the bodies of those that take a path, address, program or file content were read. No server or phone caller reaches them (the class table refuses them), so the caller is always an app window. That window can start a terminal anyway, so none of this is a new hole. It is what a frame as in F01-1 would find.

| Command | Takes | Limit of its own |
|---|---|---|
| `launch_app` (`apps.rs:570`) | program, arguments, file | none |
| `open_file` (`apps.rs:710`) | path, program (`handler`) | `os_open::check` only when neither a handler nor a default app applies |
| `set_ide_launcher` (`ide.rs:218`) | program, **stored** and run by `open_project_in_ide` | IDE id only |
| `resolve_app_icon` (`apps.rs:613`) | icon path | **none: any absolute path is read whole and returned** (`resolve_icon_path`, `apps.rs:2229`). Already noted on 2026-12-10; fix: accept only files under `icon_roots()` or an installed entry's own icon |
| `start_file_drag` (`apps.rs:1262`), `copy_files_to_clipboard` (`clipboard.rs:258`) | paths | drag none (gap 160); copy requires that the file exists |
| `pty_drop_files` (`terminal.rs:419`) | paths, copied to the tab's inbox | regular file and size cap; follows links (gap 139) |
| `save_clipboard_image` (`clipboard.rs:98`), `mobile_attach_desktop_image` (`mobile_control.rs:167`) | `project_dir` | confined to `project_dir`, but the caller names it and it is not compared with the known projects. New file only for the first; inbox rules for the second |
| `list_recent_downloads` (`fs.rs:277`) | folders | none; names, sizes and dates only |
| `open_in_file_manager` (`projects.rs:3309`) | folder | must be a folder, then `os_open::check` |
| `embed_capability` | path, program | answers a yes/no and the program; opens nothing |
| `agent_next_prompt` (`agents.rs:1848`) | `tab_dir` | same lookup as `agent_tab_transcript`; not followed further here |
| `connect_pair` | server address | judged in `services/connect.rs`; the user types it |

Confined by design: `open_external_url`, `browser_open_live`, `connect_open_download` (addresses); `browser_download_decide`, `global_inbox_open`, `sync_handoff_reveal`, `close_tracked_window` (an id or name looked up again in the backend); `voice_model_install_script` and `voice_natural_install_script` (catalog entries); `print_pdf_native` (bytes) and `print_html_native` (macOS; script off, throw-away data store); `print_*` (printer-name check; the leading `-` and the fixed temp name are noted since 2026-11-26).

### What the two tripwire tests really pin

`CspTripwire.test.ts` pins what the model says (line 528) for `tauri.conf.json`: `script-src` exactly `'self' blob:`, `default-src` exactly `'self'`, no `unsafe-eval`, and `object-src`, `base-uri`, `form-action` `'none'`. Limits:
- **The preview policy's text is pinned, not its place in the document.** That is why F01-3 passes it.
- `tauri.macos.conf.json` and `tauri.vulkan-loader.conf.json` are not checked for a `security` block of their own. Neither has one today.
- `frame-ancestors` is neither set nor asked for (F01-1). `connect-src` is covered by `capability_scope.rs:275-289`, for network schemes only.
- Its header still says about 300 commands.

`BrowserTripwire.test.ts` holds what it names, mostly by searching the source text. Limits:
- `sandbox=""` must appear once in `BrowserReaderView`; a second frame without it, or `innerHTML =` in a browser component, would pass. There is no such code today.
- "No command names a path" reads the calls in `lib/browser.ts`, not the Rust signatures, and `folder` is not among its words.
- "Every backend command is known" matches `pub async fn browser_*` only; a non-async one would be missed.
- Nothing in it, or in the Rust tests read, covers a frame inside a live page or the label `browser-*` at the command gate. The F01-1 fix needs both: `window_may_call("browser-1", …)` is `false`, and the frame policy.

### Popouts, presenter and transport: no finding

- A popout's answers are tied to the calling window (`detached_retire_ack`, `_ready`, `_first_paint`, `_is_parked`); titles and focus refuse labels outside `detached-*`; presenter labels are checked by shape. `privacy_curtain_set` and `presenter_swap_screens` take the window from the caller.
- The seed protocol has no sender check at all: any window that may emit can seed, edit or close popouts. That is fine between `main`, `detached-*` and `present-*`, which are equally trusted; the Connect window is the exception (F01-5).
- Hardening: `attach_subwindow(registry_id)` destroys whatever window has that label, `main` included. Its siblings check the `detached-` prefix; this one should too.
- `wsClient` checks the server's `hello` field by field, never repeats a call after a drop and guards its parsing. `BridgeSocket` picks a random event name, and its frames go to the Connect window only.
- `BrowserBlockedNotice`, `BrowserStartPage`, `BrowserAddressBar`: addresses are shown as whole text, a refusal has no way past it, and a restored tab loads nothing by itself.

### Corrections to the first pass

- "`connect`, which is held to a short list" (stale-rows section) is true for app commands only; see F01-5.
- The threat model has no row for the Connect window. It needs one, with F01-5.
- F01-1 to F01-4 are unchanged in severity and confidence.
