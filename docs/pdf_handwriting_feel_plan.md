# PDF drawing, handwriting-app feel — plan

> **Status:** built 2026-12-05 (steps A–D), never run live. Handoff: `docs/pdf_handwriting_feel_handoff.md`.

The user's ask (2026-12-05), in short: improve the PDF marking's drawing mode
(not the markup round) so it works like a handwriting app, on the desktop and
especially in the PWA. Read as: the **act of drawing** on a PDF page while marking (pen,
highlighter, eraser, zoom, gestures) should feel like a handwriting app. The
agent side of Mark up (Submit, rounds, questions, ticks, the prompt) is not
part of this.

Related: `docs/context/phone_markup.md`, `docs/done/markup_notes_style_plan.md`
(the dock, user-approved), `docs/done/markup_tools_plan.md`,
`docs/markup_improvement_plan.md`.

## Why — where drawing falls short today

Read from the code on `develop` at `2c4b6e7d9`:

1. **Raw samples become the stroke.** Neither host filters the pointer's
   samples (`MarkupView.tsx` `onPointerMove`, `PdfMarkupLayer.tsx`
   `onPointerMove`): hand and sensor jitter, and above all a mouse's
   staircase, are stored and drawn as they come. Pressure is stored per sample
   unsmoothed, and every piece is drawn at its own constant width
   (`rasterize.ts` `drawMark`), so a quick change of pressure shows as beads.
2. **The ink trails the pen.** `paintStrokePiece` draws up to the midpoint
   *before* the newest sample; the last half-segment appears only with the
   next sample or at lift. No predicted samples are used.
3. **Styled strokes go through React.** The highlighter, dashed and arrow
   strokes, and a stroke held for a shape, call `setPreview` on every pointer
   move: a render of `MarkupView` (2500 lines) or of the desktop page per
   sample, then a clear and repaint of the layer canvas.
4. **`finishStroke` forgets pressure.** `simplify` (Ramer–Douglas–Peucker)
   looks at positions only: a straight stroke that thins out keeps two points
   and one width.
5. **A pen with one voice.** A finger or a mouse always draws the even base
   width; a stylus always draws by pressure. Handwriting apps offer a
   ballpoint (even), a fountain pen and a brush.
6. **Pinch zoom re-renders per touch move** on the phone (`setZoom` in
   `onTouchMove` → layout of every page and canvas each frame).
7. **No undo/redo gesture** on the phone; the eraser shows no reach while it
   rubs on a touch screen; the eraser stays armed after use.
8. **Draw-and-hold knows two shapes** (line, ellipse); handwriting apps also
   square up rectangles and triangles.

## Fixed decisions

1. **The stored mark and the backend do not change.** `InkMark` stays
   `{ kind, color, width, points: [x, y, pressure][], style? }`; `inkWidth`,
   `strokePieces` (midpoint quadratics, one constant width per piece) and
   `markup_pdf.rs` stay as they are, so the layer on screen, the PNGs Submit
   sends and the marked PDF keep drawing one stroke alike. Everything new
   shapes **which points and pressures are stored**, and how the stroke in
   flight is shown. No Rust edit, no new command, no wire change, no new
   `PenStyle` value (the Rust `Mark` is `deny_unknown_fields`).
2. **The dock stays** (six slots, options on a second press, agent state
   behind the badge — the user's 2026-11-07 decisions). New choices are rows
   inside the existing option popovers.
3. **Colours stay plain colours**; no custom colour picker.
4. **One shared engine for both hosts** in `mobile-web/src/markup/`, pure
   where it can be, imported by the desktop as the rest of the core is.
5. **Input rules stay:** until a pen has drawn, one finger draws; afterwards
   only the pen draws and fingers scroll and pinch; the Draw / Scroll switch,
   palm rejection, the pen switching Mark up on.
6. Never run live by an agent; no app start. Verification is unit tests,
   the gates, and click-through steps for the user.

## Decisions made here (recorded, not asked — flagged for the user)

- **Pen tips** `PenTip = "ball" | "fountain" | "brush"` — a pen preference
  only (`PenPrefs.tip`, `PenPreset.tip?`), never stored on a mark. It decides
  the pressures stored for a plain-pen stroke:
  - `ball`: every sample `0.5` — one even width, whatever the device.
  - `fountain` (default): a stylus's pressure through the pressure curve,
    smoothed; a finger or a mouse gets a mild speed response (slow = a little
    wider, fast = a little finer, stored pressure within about 0.35–0.65) and
    a short taper at both ends.
  - `brush`: the same sources over the whole range (about 0.05–1) with a
    longer taper.
  The options show the pen's kinds as **one row**: Ballpoint · Fountain ·
  Brush · Dashed · Arrow (the last two are `style`; picking a tip sets
  `style: "pen"`).
- **Shapes on hold** grow by rectangle and triangle (closed strokes with
  three or four clear corners); corners are stored as doubled points so the
  midpoint curves keep them sharp.
- **Eraser returns** (`PenPrefs.eraserReturns`, off by default): after one
  erasing gesture the tool armed before the eraser comes back.
- **Phone gestures while marking:** a two-finger double tap undoes, a
  three-finger double tap redoes (as in handwriting apps); a short toast
  names what happened.
- **Not in this run** (listed in the handoff for the user): scribble-to-erase,
  circle-to-lasso, ink saved into the PDF itself as `/Ink` remarks (Annotate
  mode), a zoom window, the Rust baker interpolating widths.

## Steps

### A. Shared ink engine (`mobile-web/src/markup/`) — lands first

New pure module **`stroke.ts`**:

- `type InkSample = { x: number; y: number; pressure: number; t: number; stylus: boolean }`
  — page units, the device's raw pressure, a millisecond time stamp
  (`PointerEvent.timeStamp`).
- `type StrokeTuning = { style: PenStyle; tip: PenTip; curve: PressureCurve; unit: number }`
  — `unit` = page units per CSS pixel, so thresholds are in screen terms at
  any zoom.
- `class StrokeBuilder` (or a pure reducer of the same shape):
  - `add(sample)`: takes a real sample; drops one closer than a fraction of a
    CSS pixel to the last kept; filters position with a speed-adaptive low
    pass (a One Euro filter or equal: steady at rest, no visible lag at
    speed; stronger for a non-stylus pointer, where a mouse's staircase is
    the problem); filters pressure with a low pass; applies the tip (above).
  - `points()`: the stabilised points so far. A point once returned never
    changes except the last few the filter still settles — document the
    bound (`SETTLING`), the hosts redraw only that tail.
  - `preview(predicted?: InkSample[])`: `points()` extended to the pointer's
    true newest position (and through predicted samples), for display only.
  - `finish()`: the stroke as it is stored: ends exactly at the last real
    sample, tapers applied. A tap (one sample, or all within a pixel) stays a
    dot at an honest width.
  - Styles other than `pen` (marker, dashed, arrow): positions filtered the
    same way, pressure the even `0.5`.
- Deterministic: time comes only from the samples.

**`layer.ts`:**

- `simplify` keeps pressure: a sample is dropped only if both its position
  (as today) and its pressure (off the straight line between the kept
  neighbours by more than `PRESSURE_TOLERANCE`, about 0.06) are within
  tolerance. `finishStroke` passes that on; evenly-pressed strokes simplify
  exactly as before (existing tests keep passing unchanged).
- `snapStroke`: rectangle and triangle as above, tested for corner sharpness
  through `strokePieces`; line and ellipse unchanged. Check `cutStroke`,
  `cutStrokeByRect`, `touches`, `moveMarks`, `resizeMarks` on a stroke with
  doubled points.

**`pen.ts`:** `PenTip`, `PEN_TIPS`, `PenPrefs.tip` (default `fountain`),
`PenPreset.tip?`, `PenPrefs.eraserReturns` (default `false`); parsing of older
records (absent → defaults; `PREFS_VERSION` stays 2 — the fields are
additive); `samePreset`/`presetOf`/`applyPreset` carry the tip for a pen
preset; a helper `penKinds` / `armPenKind(prefs, kind)` for the one-row
choice; `nextStyle`'s cycle (desktop `P` again) walks the five kinds.
`strokePressure` stays (the builder calls it for a stylus).

New **`wetInk.ts`** — the stroke in flight, imperative, no React state:

- `class WetInk` bound to a 2D context and a page→canvas transform
  (`scale`, `dx`, `dy`), given a mark (`InkMark` whose `points` are the
  builder's `preview()`), paints once per animation frame at most
  (`requestAnimationFrame`, injectable for tests): clears what the last frame
  drew (a padded dirty rectangle) and draws the stroke with `drawMark` — the
  drawing the finished stroke gets, so nothing moves at lift. Works for every
  ink style and for a snapped-shape preview.
- `clear()` when the gesture ends; `drop()` gives the backing store back.
- The context is a plain `getContext("2d")`. (It first asked for
  `{ desynchronized: true }`; Chrome on Android shows such a canvas as an
  opaque overlay, black where transparent, so the page went black under the
  first stroke. Dropped 2026-12-17.)
- `rasterize.ts`: export what `WetInk` needs; `paintStrokePiece` may stay for
  callers not yet moved, and goes once both hosts are on `WetInk`.

Shared strings and register rows, added **once here** so B and C do not
collide: i18n keys in `src/lib/i18n/en.ts` (and the other dictionaries the
neighbouring `mobile.markup.*` keys are translated in) —
`mobile.markup.tip.ball|fountain|brush`, `mobile.markup.penKind` (the row's
label), `mobile.markup.eraserReturns` (+ hint), `mobile.markup.undone`,
`mobile.markup.redone`, `mobile.markup.gesturesHint`; `dock.tsx` icons/names
for the three tips; `src/lib/untested.ts` rows `mobile.markup.ink2`,
`desktop.markup.ink2` (engine + tips + shapes + eraser returns),
`mobile.markup.gestures` (pinch, two/three-finger double tap, eraser ring).

Tests (`src/__tests__/pdf/PdfMarkupStroke.test.ts`, and additions to
`PdfMarkupCore.test.ts` / `PdfMarkupTools.test.ts` / `PdfMarkupPen.test.tsx`):
jitter in → smoother out (path length shrinks, end points honest); a mouse
staircase straightens; no lag bound broken at speed; ball = all `0.5`;
fountain without pressure stays inside its band and tapers; stylus pressure
is smoothed but reaches its plateau; `finish()` ends on the last sample; a tap
is a dot; pressure-aware `simplify`; rectangle/triangle snapping incl. sharp
corners and the "handwriting is not a shape" negatives; prefs round trip and
old records; `WetInk` paints once per frame, clears its dirty rectangle, and
draws what `drawMark` draws.

### B. Phone host (`mobile-web/src/components/MarkupView.tsx`, `style.css`) — after A, beside C

1. Ink through the engine: `onPointerDown/Move/Up` feed a `StrokeBuilder`
   (coalesced samples; predicted ones only to `preview`); the stroke in
   flight is drawn by `WetInk` on a wet canvas (one, bounded in size — the
   visible viewport at the device's pixel ratio, or the active page's layer
   size; mind Safari's canvas memory, `MAX_ALIVE`); no `setPreview` per move
   for ink or for the held shape. At lift the mark is committed
   (`finish()` → `finishStroke` → `add`) and the wet canvas is cleared only
   once the layer canvas has painted the committed mark (no flicker, no
   double-dark highlighter frame). The highlighter's look in flight matches
   the committed one (alpha, blend).
2. Pinch: while two fingers are down the pages are scaled with a CSS
   transform (and scrolled) — no `setZoom` per move; the zoom state, layout
   and the sharper redraw commit when the pinch ends (or pauses), keeping
   what was under the fingers under them (`pendingScroll` math). A plain
   two-finger drag still scrolls.
3. Two-finger double tap = undo, three-finger double tap = redo, only while
   marking, never while a pen is down, never when the fingers moved or
   pinched; a small toast (`mobile.markup.undone` / `redone`).
4. Eraser ring: while the eraser (or a stylus's eraser end / side button)
   rubs, a ring of its reach follows the contact point.
5. Options: the pen-kind row (Ballpoint · Fountain · Brush · Dashed · Arrow)
   in the pen's options, **Eraser returns** in the eraser's options; presets
   show and carry the tip.
6. `UntestedTag` pills for `mobile.markup.ink2` and `mobile.markup.gestures`.
7. `docs/context/phone_markup.md` and the phone part of
   `docs/help/pdf-and-markup.md`.

### C. Desktop host (`src/components/embed/pdf/PdfMarkupLayer.tsx`, `PdfMarkupDock.tsx`, `usePdfMarkup.ts`, `PdfViewer.tsx` markup keys) — after A, beside B

1. Ink through the engine (mouse, pen tablet, touch screen): `StrokeBuilder`
   + `WetInk` on a wet canvas over the page's markup canvas; coalesced and
   predicted samples; no `preview` state per move for ink or the held shape;
   same no-flicker commit as B. Mind WebKitGTK (the Linux window): no
   animated blurred shadows, no new opacity loops; `getPredictedEvents` and
   `desynchronized` may be missing — feature-test.
2. Dock options: the pen-kind row, **Eraser returns**; favourites carry the
   tip; `P` pressed again walks the five kinds; tooltips name the tip.
3. Eraser returns wired in `usePdfMarkup` (after an erase gesture lifts; the
   held-`E` quick eraser already returns by itself — leave it).
4. `UntestedTag` pill for `desktop.markup.ink2`.
5. The desktop part of `docs/help/pdf-and-markup.md`; `ImageView`'s markup
   uses the same layer — confirm it still draws.

### D. Final review — after B and C are integrated

One reviewer over the whole range: cross-host consistency (a stroke drawn on
the phone and on the desktop stores alike), leftover per-move React state on
the ink path, flicker/ordering at lift, memory (wet canvas dropped), i18n
keys present in English, `untested.ts` rows and pills, brand-check, lint
warnings not grown. Fixes confirmed bugs only, each with a regression test;
design objections go to the handoff under **Flagged for user**.

## Organisation

Disjoint hosts once the engine's interface is fixed → **contract first, then
parallel**: A alone; then B and C in parallel, each in its own worktree
branched from A's tip; the main session integrates (A, B, C in that order),
runs the gates on the integrated tree, then D reviews it. Four Opus subagents
in all, at most two at once. The filemap rows (one line per row) are applied
by the main session at landing.

| Agent step | Plan section | Files (main ones) |
|---|---|---|
| A | A | `mobile-web/src/markup/{stroke,wetInk}.ts` (new), `layer.ts`, `pen.ts`, `rasterize.ts`, `dock.tsx`, `src/lib/i18n/*`, `src/lib/untested.ts`, tests |
| B | B | `mobile-web/src/components/MarkupView.tsx`, `mobile-web/src/style.css`, phone docs |
| C | C | `src/components/embed/pdf/PdfMarkupLayer.tsx`, `PdfMarkupDock.tsx`, `usePdfMarkup.ts`, desktop tests, help doc |
| D | D | the integrated range |

## Verification

- Gates per step: `scripts/gates.sh` (frontend only here: `npm run build`,
  `npm test`, `npm run lint`, `scripts/brand-check.sh`); test **counts**
  reported, not just exit codes.
- Live (the user, after the dev build): see the handoff's click-through.
