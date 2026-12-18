# The README promo

`promo.html` + `scenes.js` play the README's 90-second promo on a frame clock;
`render.mjs` turns them into `screenshots/promo.mp4` and `screenshots/promo.gif`.

The app windows in it are the real app. `snapshot.test.tsx` renders `src/`
under vitest and jsdom, once per scene state: Lantern (the default interface)
in the default theme, with a mocked backend full of demo data (projects
`thesis`, `web-shop`, `hpc-sim`, `notes`; their chats, Git history, calendar,
Board). It writes each state's DOM to `snapshots.js` (generated, gitignored).
`promo.html` loads that file and the app's own `src/styles/index.css`, shows
each state as a 1280×720 window scaled onto the stage, and fixes up what jsdom
could not measure (pane sizes) and what only a dev build shows (the side
panel's debug footer, the untested pills). What a snapshot cannot hold is drawn
into it by `scenes.js`: terminal output, PDF pages, the code in the editor,
the shop preview, the loss plot, the cursor and a few cards (the markup's Send
bar, the mail proposals, the reminder, Tabby's answer, the machine menu).

So a promo picks up most UI changes by rendering again. When a surface a scene
clicks moves or is renamed, the scene's selectors in `scenes.js` need updating;
a missing cursor target is logged as `cursor target missing`.

## Watch and edit

Make the snapshots once (`node docs/promo/render.mjs --snapshots-only`, about
4 minutes), then open `docs/promo/promo.html` in a browser from inside the
repo. It plays in real time with a scrubber; `?t=<seconds>` opens it paused at
a moment. `?render=1` hands the clock to the renderer.

A scene state is one entry in `STATES` in `snapshot.test.tsx`: the active
project, the tabs to open (agent tabs name a transcript in `CHATS`), demo
replies for backend commands, and the clicks to make after (`after`).

A scene is one entry in `SCENES` (the intro lives in `promo.html`, the rest in
`scenes.js`): `dur`, its markup (`snapWin(state, id)` for a window), and these
declarative parts, which also produce the sound:

- `cursor: [{at, to, move, click}]`: `to` is a selector, `[x, y]`, or a
  function of the scene's root that returns an element.
- `types: [{id, text, at, cps}]`: fills every `[data-type=id]` (and makes the
  key sounds; a scene typing into a real textarea sets its value in `update`).
- `data-in` / `data-out` on an element (local seconds, `data-fx` for the
  motion, `data-sfx` for a sound when it appears). `init` may set these on the
  snapshot's own elements.
- `init(root)` once the windows are laid out, `update(t, root, api)` every
  frame. `seq()` crossfades a scene's stack of windows as the cursor clicks.

Durations must add up to 90 s, or the README's "90 seconds" is wrong. The GIF's
cuts are `GIF_CUTS` in `render.mjs`, in seconds of the video; moving a scene
moves them.

## Render

```sh
npx playwright-core install chromium-headless-shell   # once
node docs/promo/render.mjs                             # about 15 minutes
```

It refreshes `snapshots.js` first; `--reuse-snapshots` keeps the last one.
Needs GStreamer with `x264enc`, `voaacenc` and `mp4mux`, and `python3` with
Pillow. `--out-dir <dir>` writes elsewhere, which is useful to check a render
before it replaces the committed one. The video is 1920×1080 (`--scale 1.5`:
the page is laid out at 1280×720 and drawn 1.5 times sharper); the GIF is
800 px wide (`--gif-width`). A changed `promo.mp4` or `promo.gif` needs its new
blob id in `scripts/privacy-reviewed-binaries.txt` before a push.
