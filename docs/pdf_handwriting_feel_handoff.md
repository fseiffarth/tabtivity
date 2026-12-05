# PDF drawing, handwriting-app feel — handoff

Plan: `docs/pdf_handwriting_feel_plan.md`. Never run live by an agent.

## Status

| Step | State | Commits | Gates |
|---|---|---|---|
| A — shared ink engine | done, on its branch | `8d6903641` (on `2c4b6e7d9`) | build, lint, brand pass; `npm test` 1351 files / 14344 tests |
| B — phone host | done, on its branch | `2fec7eeae` (on A) | build, lint (no new warnings), brand pass; `npm test` 1354 files / 14364 tests |
| C — desktop host | done, on its branch | `6d032a7a2` (on A) | build, lint (no new warnings), brand pass; `npm test` 1351 files / 14356 tests |
| D — final review | waits for B + C | | |

## Engine interface (from A)

`mobile-web/src/markup/stroke.ts` — `StrokeBuilder(tuning)` with `add(sample)`,
`points()`, `preview(predicted?)`, `isTap()`, `finish()` (pure, repeatable);
`InkSample = { x, y, pressure, t, stylus }`, `StrokeTuning = { style, tip,
curve, unit }` (`unit` = page units per CSS px). A 2D One Euro filter, light
for a stylus (lag about 0.26 px), stronger for a mouse or finger (about
1.3 px); points at least 0.5 px apart; stylus pressure low-passed (18 ms);
finger/mouse pressure from speed, with ease-out tapers.

`mobile-web/src/markup/wetInk.ts` — `WetInk(ctx, { scale, dx, dy, scheduler })`
with `show(mark)` (one paint per frame, through `drawMark`), `flush()`,
`clear()`, `drop()`, `setTransform()`.

`layer.ts` — `PRESSURE_TOLERANCE = 0.06`, `simplify(points, tolerance,
pressureTolerance)`, `snapStroke` also returns triangles and rectangles
(corners doubled: `[A, B, B, C, C, D, D, A]`).

`pen.ts` — `PenTip`, `PEN_TIPS`, `DEFAULT_TIP`, `PenKind`, `PEN_KINDS`,
`PenPrefs.tip`, `PenPrefs.eraserReturns`, `PenPreset.tip?`, `penKindOf`,
`armPenKind`, `nextPenKind`, `afterErase`, `samePreset` (exported).

`dock.tsx` — `TIP_LABEL_KEYS`, `PEN_KIND_KEYS`, `PenKindIcon`.

Lift order for a host: last sample → `finish()` → `finishStroke` (never for a
snapped shape: `simplify` would drop the doubled corners) → `wet.flush()` →
commit → `wet.clear()` once the layer canvas has painted the mark.

## Choices and gotchas

- A: the untested rows are added by each host with its pills (the register's
  audit fails on a row no pill uses).
- A: a short finger/mouse stroke (under three taper lengths, 24 px for the
  fountain) widens a little at its start when lifted: in flight the start
  tapers over the whole taper length, the stored stroke caps each taper at a
  third of its length.
- A: erasing on a rectangle's doubled corner splits the stroke in two.
- A: a favourite without a tip (the defaults, every older one) matches any
  tip and keeps the tip that is armed.

- B: each kept page has a wet canvas at 0×0; only the page drawn on is sized
  (to its layer canvas's pixel size), so at most one extra layer-sized canvas
  (`MAX_RENDER_WIDTH` 2048) exists. At lift the kept mark is drawn onto the
  layer canvas with `drawMark` and the wet canvas cleared in the same task.
- B: the pinch scales `.markup-pages` with a CSS transform; the zoom commits
  on lift or after `PINCH_REST_MS` (300 ms) through `flushSync(setZoom)`, the
  scroll from `pinchScroll` (page-aware, clamped), the transform derived from
  that same clamped scroll. Fingers must move `PINCH_SLOP` (10 px) first, so a
  two-finger tap stays a tap.
- B: double tap limits (`tapGesture.ts`): tap ≤ 300 ms, gap ≤ 350 ms, slop
  12 px, same finger count twice; only while marking, never with a pen down.
- C: the wet canvas is sized to the page's layer canvas at pointer down,
  cleared by the layer's own repaint of the committed mark (same effect, so no
  frame shows neither or both), and given back after `WET_LINGER_MS` (1.5 s)
  without a new stroke — not after every stroke, which would reallocate a
  page-sized backing store per letter.
- C: the layer's box is read once per gesture and dropped on any scroll or
  zoom; no layout read per sample.
- C: `MarkupEdit.erased()` is the eraser-returns hook; it is skipped for a
  pen's eraser end and while `E` is held.

## Flagged for user

- Read of the ask: "pdf marking, drawing mode (not markup)" was taken as the
  feel of drawing while marking, not the agent's round. If a separate
  handwriting mode that saves ink **into the PDF** (Annotate with `/Ink`
  remarks) was meant, that is not in this run.
- Decisions recorded without asking (plan, "Decisions made here"): three pen
  tips with Fountain as the default, rectangle and triangle on hold, Eraser
  returns (off), two/three-finger double tap for undo/redo on the phone.
- A, to try live: the mouse/finger filter rounds the cusps of small quick
  mouse writing by about 1 px (the price of straightening the staircase); a
  fast brush stroke by finger or mouse gets thin (about 0.41× the base width);
  any closed four-cornered stroke held still becomes a straight-sided
  quadrilateral, squared up when its corners are near right angles.

- B: at a pinch commit only the page under the fingers lands exactly; pages
  further away shift by about 12 px × (zoom ratio − 1) per gap (the gaps do not
  scale in the layout but do in the transform).
- B: the pinch and tap limits (10 px, 300 ms; 300 / 350 ms, 12 px) and the
  toast's 1.2 s are desk values — tune on a device.
- B: the phone's default pen is now the Fountain tip: a finger's stroke
  tapers a little and no longer stores an even 0.5 pressure. Ballpoint gives
  the old even line.
- B: a favourite reads "Favourite n · kind" (German "Vorlage").
- C: `P` walks the five pen kinds only while the pen's options are open
  (`P` arms the pen, `P` again opens its options, further `P` walks). Always
  walking would take away the keyboard way to open the options.
- C: `desynchronized: true` on WebView2 (Windows) may show the wet canvas's
  clear one frame early — a one-frame gap at lift. If that shows, drop the
  hint in `startWet` (`PdfMarkupLayer.tsx`).
- C: saving a favourite that differs from a default one only by its tip
  replaces that default (a tipless favourite matches any tip).
- C: a favourite shows its tip only in its tooltip.

## Click-through for the user

_Filled in at landing._
