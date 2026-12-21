# Frontend invariants

Rules for `src/` and `mobile-web/` that an agent would otherwise get wrong.
`AGENTS.md` § Invariants points here. Read this file whole before your first
frontend edit of a session.

- Gate remote/SFTP/git probes on connected: a sync command against a dead
  session can freeze the window.
- Gate work in hidden panes (`PaneVisibleContext`) and catch up on show.
- Never animate a blurred `box-shadow` (WebKitGTK software path); use a static
  shadow pseudo-element and animate opacity. Opacity is not free there either:
  a new loop or entry not tied to work in progress stops under
  `[data-software-paint]` (`docs/context/desktop_ui_system.md`).
- A link reaches the browser only after the user saw its exact address and
  said yes: `lib/externalLinks` `openExternalUrl` (the window's
  `LinkOpenHost` asks); `openShownUrl` only from a surface that already shows
  that exact URL (ESLint).
- Enforced by ESLint (`eslint.config.js`): subscribe through
  `subscribeTauri`/`useTauriListener`, never a bare `listen()`; path
  leaf/parent via `lib/paths` `basename`/`dirname`, never
  `.split("/").pop()`/`lastIndexOf("/")`; ask through `useDialogs()`, not
  plugin-dialog `confirm`/`ask`/`message`.
- Viewer features go in the shared `ProjectFilesView`, not one host.
- YAML/table viewers edit surgically: comments, quoting, line endings survive.
- Never render a missing sensor reading as zero; omit it.
- Python interpreter precedence comes from the backend; don't re-rank.
- Experimental features use `useExperimental`.
- Menus/dialogs use the one shared scheme; portaled dialogs set an explicit
  `color` (`body` has none → black text).
