# PDF drawing, handwriting-app feel — handoff

Plan: `docs/pdf_handwriting_feel_plan.md`. Never run live by an agent.

## Status

| Step | State | Commits | Gates |
|---|---|---|---|
| A — shared ink engine | done, on its branch | `8d6903641` (on `2c4b6e7d9`) | build, lint, brand pass; `npm test` 1351 files / 14344 tests |
| B — phone host | done, on its branch | `2fec7eeae` (on A) | build, lint (no new warnings), brand pass; `npm test` 1354 files / 14364 tests |
| C — desktop host | done, on its branch | `6d032a7a2` (on A) | build, lint (no new warnings), brand pass; `npm test` 1351 files / 14356 tests |
| D — final review | done | `56ad6c6db`, `de56c5b7a`, then the main session's guard for the undo gesture | build, lint (31 warnings, as before), brand pass; `npm test` 1354 files / 14378 tests |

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

- D fixed: a snapped rectangle or triangle could put a corner a few units
  off the page (the fitted sides cross past a rounded hand-drawn corner), and
  the backend refuses a round with a sample more than 2 units off the page —
  `snapStroke(mark, size)` now keeps the corners on the page.
- D fixed: with Eraser returns on, an erase in Annotate or Black out could
  hand back the pen, a tool those layers do not have (ink there makes the
  save fail) — only a tool of the open layer's own toolbar comes back.
- Main session: the two/three-finger double tap does nothing while a note is
  being written, a gesture is in flight or a Submit is running (an undo under
  an open note would shift the mark its Add replaces).
- Main session: samples stamped alike do not read as a burst of speed (the
  speed estimate is low-passed) — pinned by a test, no code change needed.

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

- D, for a device to settle: every frame redraws the whole stroke in flight
  (one canvas stroke per piece) — a very long stroke on an older iPad could
  stutter; the desktop's cached layer box is dropped on scroll and zoom only,
  so a window resize in mid-stroke would offset the rest of that stroke.
- D, there before this run: the Undo **button** under an open note has the
  hazard the gesture is now guarded against; an area-eraser or lasso overlay
  stays on screen when a second finger abandons the gesture.
- Not in this run: scribble-to-erase, circle-to-lasso, ink saved into the PDF
  itself (`/Ink` remarks in Annotate), a zoom window.

## Checked in a real browser engine (2026-12-05, after landing)

Not a person with a pen: the real code bundled into a probe page and driven
with synthetic pointer and touch events sent in real time, canvas pixels read
back. Run twice, with the same outcome in both: WebKitGTK 2.x (the desktop
app's own engine, an offscreen view on a `broadwayd` display) and headless
Firefox 160. The figures below are Firefox's; WebKitGTK's differ by a few
pixels of anti-aliasing and are noted where they differ more. WebKitGTK
builds no `Touch` from script, so its touch gestures were sent as plain
events carrying the same touch lists.

Desktop — the real `PdfMarkupLayer` with a stub `edit`, 612 × 792 page:

| Check | Result |
|---|---|
| Mouse staircase, diagonal: turning summed along the stored stroke | 41.3 rad raw → 9.1 rad |
| Mouse wave / small quick writing: same | 38.0 → 11.7 / 194 → 57 (cusps kept) |
| Stored stroke ends on the last sample | 0 px off (mouse), 0.02 px (pen) |
| Ink's leading edge to the pointer in mid-stroke | 0 px (the dashed pen: within a gap) |
| React renders of the host during 110–150 moves | 0 |
| Pointer handler cost per event | 0.14–0.26 ms |
| Lift: wet canvas / layer canvas ink, one frame later | wet 0, layer = the wet stroke's pixel count (never both, never neither in a frame) |
| Highlighter alpha before and after lift | 102 / 102 (no darker frame) |
| Pixels that differ between the stroke in flight and the kept one | 37–116 of 590–3900 (edges, end taper) |
| Ballpoint pressures stored | all 0.5 |
| One paint of the stroke in flight, 500 / 2000 / 5700 points | 1.5 / 4.4 / 11.6 ms |
| Rough rectangle, held | 8 points, corners squared on the axes |

Phone — the real `MarkupView` over a picture, 960 px wide:

| Check | Result |
|---|---|
| Finger stroke, pen stroke with pressure: ink to the tip in mid-stroke | within 1–2 px |
| Lift, in the same task as the pointer-up | wet canvas empty, layer holds the stroke |
| Highlighter (armed from the dock): alpha in flight / pixel count before and after | 102 / equal |
| Two-finger double tap, then three-finger | last stroke gone + "Undone", back + "Redone" |
| Pinch 120 → 216 px: during | CSS transform only, layout width unchanged (no layout per move) |
| Pinch: after the fingers lift | transform gone, width × 1.6, layer canvas redrawn at the new size |
| The page point under the fingers, during and after the commit | 0.8 px off both times (WebKitGTK: 0 / 0.8 px) — no jump |
| A stroke drawn after the pinch | lands where the pointer was, in page terms |

The probe is not in the repo (it lives in the ignored `tmp/ink-probe/`).
What it cannot say: how it feels in the hand, Safari / Chrome on a device
(WebKitGTK shares Safari's engine, not its touch and Pencil input), the
Pencil's real sample timing, an older iPad's canvas speed.

## Click-through for the user

After the dev build (the phone app is baked into it: rebuild, relaunch).

**Phone / iPad**

1. Open a PDF, Mark up. Write quickly with the pen, then with a finger: the
   ink follows the tip, nothing jumps at lift. The highlighter does not flash
   darker at lift.
2. Tap the armed Pen: one row — Ballpoint, Fountain pen, Brush pen, Dashed,
   Arrow. Try each (Ballpoint even, Brush the widest range). Save a
   favourite: it shows the kind's icon and arms it again.
3. Draw a rough rectangle, triangle or line and hold the pen still: it
   snaps; lift to keep it.
4. Eraser options → Return to the pen after erasing; rub a stroke and lift:
   the pen is back, and a ring followed the eraser.
5. Pinch in and out, rest in mid-pinch: smooth, the spot under the fingers
   stays, no jump at lift. Also at the last page's bottom and the top-left.
6. Tap twice with two fingers: undone, "Undone" shows. Twice with three:
   redone. A two-finger scroll must not undo.
7. Annotate and Black out still draw, erase and save.

**Desktop**

1. Mark up a PDF and write with the mouse: smooth lines, no staircase, ink up
   to the cursor, nothing jumps at lift. `H`, highlight across text and over
   an earlier highlight: no flash at lift.
2. Pen twice → the kind row; with the options open, `P` walks the five
   kinds. The Pen button's tooltip names the kind.
3. Save a favourite with Brush pen; pick Ballpoint; Shift+5 brings the brush
   back.
4. Draw a rectangle or triangle, hold still about half a second, let go.
5. Eraser twice → Return to the pen after erasing; rub and let go. Hold `E`,
   rub: still the eraser until `E` is released.
6. A picture's Mark up: draw, zoom with the wheel, draw again.
7. Hold the button, scroll with the wheel, keep drawing: the ink stays under
   the cursor.
