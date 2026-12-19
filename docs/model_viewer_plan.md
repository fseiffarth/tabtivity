# 3D model viewer (STL · OBJ · PLY · GLB) — plan

Status: steps A–C and review on develop (2026-12-19); step W (Worker) running. Handoff:
`docs/model_viewer_handoff.md`.

## Why

STL and other mesh files have no viewer. The desktop shows them as
`ViewlessFile` (Open with its app… / Show in folder; the Reader's Data tab
names "an STL the agent sent" as the example), the phone as the no-preview
card. Agents produce STL/OBJ/GLB (CAD scripts, 3D-print jobs, scans), and the
user wants to look at them in place, on the desktop and on the phone.

## Fixed decisions (reviewers may not undo these)

1. **Formats:** `.stl` (binary and ASCII), `.obj`, `.ply` (ASCII and binary),
   `.glb`. Not `.gltf` (separate buffers/`data:` URIs; the phone CSP has no
   `connect-src data:`), not 3MF/FBX. A GLB using Draco, meshopt or KTX2
   extensions is refused with a clear message: those need wasm/worker
   decoders, so they're out of scope.
2. **Library:** `three` pinned exact (`0.187.0`), plus the matching
   `@types/three` as a devDependency. Loaders and `OrbitControls` come from
   `three/examples/jsm/…` (`three/addons`). No other 3D dependency. three goes
   only in lazy chunks: the desktop's `lazyViewers.ts` and a `React.lazy` on the
   phone. Neither app's startup chunk may contain it. Check this by grepping the
   built entry chunks for `WebGLRenderer`.
3. **One shared core, two thin hosts.** `shared/model3d/` is plain TS with no
   React and no app imports: parsing, stats, the stage (renderer, camera,
   controls, modes, cut, measure). `src/components/embed/ModelView.tsx` (desktop)
   and `mobile-web/src/components/ModelViewer.tsx` (phone) only supply bytes,
   toolbar and strings. Strings never live in `shared/`: the core returns codes,
   and the hosts translate them.
4. **Render on demand only.** No `requestAnimationFrame` loop. A frame is
   drawn when controls change, on a resize, a mode/cut/measure change or a
   load. Draws are coalesced to one per animation frame. OrbitControls damping
   is **off**, since damping needs a loop. This satisfies the AGENTS.md
   software-paint rule. Under `[data-software-paint]` (desktop) the renderer uses
   `antialias: false` and pixel ratio 1.
5. **WebGL contexts are scarce** (WebKit allows about 16). The stage creates one
   renderer per mounted viewer. `dispose()` frees geometry, materials and
   textures, then calls `renderer.dispose()` and `forceContextLoss()`. Hosts
   call it on unmount and on file change. A sleeping or hidden desktop pane
   unmounts as it already does, so no new sleep wiring is needed. A hidden but
   mounted pane (`PaneVisibleContext` false) draws nothing.
6. **Tools** (all four the user picked): Fit (camera reset); render mode
   Smooth / Flat / Wireframe; **Cut**: one clipping plane on X, Y or Z, a slider
   across the bounding box and Flip, with back faces drawn in a darker tone while
   cutting so the cut reads (no stencil caps); **Measure**: pick two surface
   points (raycast) to get a line, two dots and the distance. A third pick starts
   over; Escape or Clear removes it. On touch, a tap that moved less than 6 px
   counts as a pick and anything longer is an orbit. **Info:** bounding-box size
   X × Y × Z and the triangle count.
7. **Units:** numbers are shown as model units with no unit claimed (STL carries
   none). For STL only, a tooltip says most STL files are millimetres. Format to
   at most 4 significant digits.
8. **Up axis:** STL and PLY are Z-up (3D-print and scan convention), OBJ and
   GLB are Y-up. A toolbar toggle "Up: Z / Y" overrides the default for the open
   file (not persisted).
9. **Materials:** GLB keeps its own materials and embedded textures, decoded
   by the core itself (safety S2: three's default `ImageBitmapLoader`
   `fetch()`es a `blob:` URL, and neither CSP has `blob:` in `connect-src`).
   PLY keeps vertex colours. STL and OBJ get
   one neutral `MeshStandardMaterial`. Lighting is a hemisphere light plus a
   directional light that follows the camera. The background follows the
   theme: the host passes the colours in, and the core never reads CSS.
10. **Limits:** the desktop draws up to 5 M triangles (1 M under software
    paint), the phone up to 1.5 M. Above that the core refuses with
    `too_large` and the host shows the count, the limit and Open externally
    (desktop) or Save (phone). Per-format byte caps from the core, checked
    before parse (safety S5): desktop OBJ / ASCII STL / ASCII PLY ≤ 64 MiB,
    binary STL / PLY / GLB ≤ 256 MiB; phone ≤ 48 MiB, ASCII ≤ 24 MiB. These
    tighten, never loosen, `readFileBytes` and `viewLimits`.
11. **Failure is a card, never a blank:** `no_webgl`, `parse_failed`,
    `compressed_glb`, `empty`, `too_large`. Each is a code from the core with
    an i18n string in the host. The desktop card keeps Open externally.
12. **Viewer id `"model"`** in `InternalViewer`, a `VIEWER_PREF_TYPES` row
    (label "3D model", extensions `.stl .obj .ply .glb`), no `VIEWER_FALLBACK`
    since the bytes are binary. Opted out, the file goes back to the external
    app as today.
13. **The phone picks by file name, not `kind`:** the host's MIME guesses for
    these are inconsistent (`application/vnd.ms-pki.stl`, `octet-stream`, …).
    No backend change is planned. If an implementer finds one is needed, they
    stop and flag it.
14. **Desktop reload:** `useDiskReloadPoll` reloads on an mtime change and
    keeps the camera, mode and cut, so a CAD script re-exporting the file
    updates in place.
15. Each surface is tagged with `UntestedTag` / `isUntested` and gets a row in
    the register. Help paragraph in `docs/help/files-and-viewers.md` (desktop
    table row) and `docs/help/mobile.md` (one line). Filemap rows. The README's
    "Native viewers" list gets one line.

## Safety requirements (fixed, from the safety review 2026-12-19)

A model file is attacker-controlled input (project folders, agent output).
The review found no network or code path for a hostile file once these
hold, and reproduced the PLY hang.

- **S1 PLY header:** preflight parses the whole header. It refuses an element
  with zero properties (`element junk 300000000` with no properties spins
  `PLYLoader` for seconds and never returns at 1e12). It refuses an element
  whose count × minimum body bytes exceeds the body, an unknown `format`, and
  bad `list` count types. After parse, every face index is below the vertex
  count and the bounds are finite; anything else is `empty` or `parse_failed`.
- **S2 GLB self-contained:** a GLB whose buffers or images carry a `uri` is
  refused before parse. A relative `uri` would be fetched from the page's
  origin, which on the phone is the authenticated phone server. The core
  decodes embedded images itself, and the loader's URL modifier allows only
  blob URLs the core created, throwing for anything else. No CSP is widened.
- **S3 GLB bounds before the loader:** image sizes are sniffed from their
  bytes (a side ≤ 8192, ≤ 16 Mpx each, ≤ 64 Mpx in total; an unknown type is
  refused). Every accessor fits its bufferView and the BIN chunk, and an
  accessor with neither a bufferView nor sparse is refused. Triangles are
  counted with node multiplicity and GPU instancing, with at most 10 000 draw
  calls, and counted again after parse.
- **S4 GLB meshes only:** lights, cameras and animations are dropped and skins
  baked to static meshes. Parse and show run in try/catch, with a test for a
  deep node chain. Draco, meshopt and basisu are refused, and no decoder
  module is ever imported (`DRACOLoader`, `KTX2Loader`, `MeshoptDecoder`,
  `MTLLoader`, `three/examples/jsm/libs/*`).
- **S5 Byte caps:** see decision 10. The parse runs on the main thread of
  the one webview that hosts every tab, so these caps are what keeps a file
  from freezing all terminals.
- **S6 Phone fetch:** model bytes are fetched with `cache: "no-store"`, like
  the other non-picture kinds (threat-model gap 70).
- **S7 Teardown:** `dispose()` also disposes the controls (their listeners
  sit on the document), disconnects the ResizeObserver, cancels the pending
  frame, revokes blob URLs and closes ImageBitmaps. `webglcontextlost` is
  `preventDefault`ed and shown as the `context_lost` card.
- **S8 Text:** no file-derived text (names, generator, three's messages that
  quote a `uri`) reaches the UI except a translated code, or `detail` as plain
  React text cut to 200 characters. Never in `title=`, HTML or logs.
- **S9 Reload (desktop):** re-parse only once mtime and size have held still
  for about 1.5 s. Skip while hidden, and keep the previous model when the new
  parse fails.
- **S10 Measure:** pick only on click or tap, never on pointer move.

## Shared core API (contract for steps B and C)

`shared/model3d/index.ts` exports:

```ts
export type ModelFormat = "stl" | "obj" | "ply" | "glb";
export function modelFormatOf(name: string): ModelFormat | null;   // by extension, case-insensitive
export const MODEL_EXTENSIONS: readonly string[];                 // [".stl", ".obj", ".ply", ".glb"]

export type ModelErrorCode = "no_webgl" | "parse_failed" | "compressed_glb" | "empty" | "too_large" | "context_lost";
export class ModelError extends Error { code: ModelErrorCode; detail?: string; triangles?: number; limit?: number }

export interface ModelStats { triangles: number; vertices: number; size: [number, number, number]; }
export type RenderMode = "smooth" | "flat" | "wireframe";
export type Axis = "x" | "y" | "z";
export interface StageColors { background: string; model: string; backFace: string; measure: string; grid: string }
export interface StageOptions {
  colors: StageColors;
  maxTriangles: number;
  lowPower?: boolean;          // software paint: no AA, pixel ratio 1
  touch?: boolean;             // pick = short tap
  onMeasure?: (m: { points: number; distance: number | null }) => void;
}

export async function parseModel(bytes: ArrayBuffer, format: ModelFormat): Promise<ParsedModel>; // throws ModelError
export function formatLength(n: number): string;                  // ≤ 4 significant digits

export class ModelStage {
  constructor(canvas: HTMLCanvasElement, options: StageOptions); // throws ModelError("no_webgl")
  show(model: ParsedModel, keepView?: boolean): ModelStats;       // throws ModelError("too_large" | "empty")
  fit(): void;
  setMode(mode: RenderMode): void;
  setUpAxis(axis: "y" | "z"): void;
  defaultUpAxis(format: ModelFormat): "y" | "z";
  setCut(cut: { axis: Axis; at: number /* 0..1 */; flip: boolean } | null): void;
  setMeasuring(on: boolean): void;
  clearMeasure(): void;
  setColors(colors: StageColors): void;
  setActive(visible: boolean): void;  // hidden: draw nothing, catch up on show
  resize(): void;                     // hosts may rely on the internal ResizeObserver instead
  dispose(): void;
}
```

Step A may refine names; the final API is recorded in the handoff and steps
B and C follow the handoff.

## i18n keys (added by step A, `src/lib/i18n/en.ts`; used by both hosts)

`viewerType.model`, `modelView.fit`, `modelView.mode.smooth`, `modelView.mode.flat`,
`modelView.mode.wireframe`, `modelView.up` ("Up: {axis}"), `modelView.cut`,
`modelView.cutAxis` ("Cut along {axis}"), `modelView.cutFlip`, `modelView.cutOff`,
`modelView.measure`, `modelView.measureHint` ("Click two points on the model"),
`modelView.measureHintTouch` ("Tap two points on the model"), `modelView.distance`
("Distance {value}"), `modelView.measureClear`, `modelView.size` ("{x} × {y} × {z}"),
`modelView.triangles` ("{count} triangles"), `modelView.stlUnits` ("STL files carry
no unit; most are millimetres"), `modelView.error.no_webgl`,
`modelView.error.parse_failed`, `modelView.error.compressed_glb`,
`modelView.error.empty`, `modelView.error.context_lost`, `modelView.error.too_large`
("{count} triangles is more than the viewer draws ({limit})"). Other languages
follow whatever the repo's i18n tests require.

## Untested register rows (step A)

`viewer.model` (desktop viewer: formats, orbit, fit, modes, up axis, size and
triangles, reload on change), `viewer.model.cut`, `viewer.model.measure`,
`mobile.outbox.model` (phone: the same viewer in `OutboxViewer`, touch orbit
and pinch, the cut and measure sheets, offline-kept file).

## Steps

### A — Core, dependency, registry, strings, docs (implementer 1)

- `three@0.187.0` + `@types/three` (matching). Install with the npm the
  lockfile was last written by (CI: Node 24's npm 11.x, e.g.
  `npx npm@11.21.0 install --save-exact …`). Keep lockfile churn to the new
  packages. Check: `npx npm@11.21.0 ci --dry-run` passes.
- `shared/model3d/` (`index.ts`, `parse.ts`, `stage.ts`, `measure.ts`, …) per the API above.
- Tests under `shared/model3d/*.test.ts` against the **real** three loaders:
  ASCII STL text, binary STL bytes built in the test, OBJ text, ASCII PLY with
  colours, a minimal GLB built in the test (or via `GLTFExporter`), a GLB
  declaring `KHR_draco_mesh_compression` (→ `compressed_glb`), empty geometry,
  the triangle cap, `formatLength`, `modelFormatOf`, measure distance and cut
  plane math. The stage's WebGL part takes an injectable renderer factory so
  its state logic (modes, cut, measure picks, dispose order, no draw while
  inactive, one coalesced draw) is unit-tested without WebGL.
- `src/lib/viewers/fileUtils.ts`: `"model"` id, `MODEL_EXTS` from
  `MODEL_EXTENSIONS`, `naturalViewerFor`, a `VIEWER_PREF_TYPES` row. Make sure
  every exhaustive switch or record over `InternalViewer` compiles. Where one
  needs a desktop dispatch, step B fills it: leave a typed placeholder that
  renders the external-open card, never a silent text view of binary bytes.
- i18n keys, untested rows, help paragraphs, README line, filemap rows for
  `shared/model3d/`.

### B — Desktop viewer (implementer 2, after A)

- `src/components/embed/ModelView.tsx`, lazy in `fileViewer/lazyViewers.ts`,
  dispatched in `FileViewerPane.tsx` (`viewer === "model"`); not in
  `TEXT_SOURCE_VIEWERS`. Copy the sibling: `MediaView`/`TensorBoardView` for
  the header, byte loading and toolbar classes (`fileViewer/toolbar.tsx`).
- Bytes via `readFileBytes(path, scope)`; reload via `useDiskReloadPoll`;
  `PaneVisibleContext` → `stage.setActive`; theme colours read from CSS
  variables on mount and on theme change; `lowPower` from `[data-software-paint]`.
- Toolbar: Fit · mode segmented control · Up: Z/Y · Cut (axis, slider, Flip,
  off) · Measure (hint, distance readout, Clear; Escape clears) · size and
  triangles at the right. `UntestedTag` pills for `viewer.model`,
  `viewer.model.cut`, `viewer.model.measure`.
- The error card per code, with Open externally.
- The Reader's Data tab: a model the agent sent now opens in the embedded viewer
  through the normal dispatch, so check `ViewlessFile` no longer catches these
  extensions.
- Tests: dispatch, viewer resolution for each extension, error card mapping,
  disposal on unmount and path change (core mocked).

### C — Phone viewer (implementer 3, after A, in parallel with B)

- `mobile-web/src/components/ModelViewer.tsx` behind `React.lazy` from
  `OutboxViewer.tsx`. Branch on `modelFormatOf(file.name)` and `limits.show`.
  Bytes: `fetch(url)` → `arrayBuffer()`, or `offline.bytes`. The keep-offline
  path (`useKeepOpened`) works for a model like any other opened file.
- Same head as the other kinds (close, title, size, Save/Share). The stage
  fills the body. A compact bottom bar with Fit · Mode · Up · Cut (opens a
  small sheet: axis, slider, Flip) · Measure (hint, distance). Touch orbit and
  pinch use OrbitControls' own touch handling. `isUntested("mobile.outbox.model")`
  pill like its siblings. iPad `paned` layout works.
- Too large / errors use the existing no-preview card with the translated
  reason and Save.
- `npm run mobile:bundle` only at landing (main agent). The implementer runs
  `npm run build`, which includes the mobile build.
- Tests: OutboxViewer routes these names to the model viewer and other names
  not; error to card mapping (core mocked).

### Review (one reviewer, after B and C land)

Bugs only, each fix with a regression test, gates rerun. Check cross-step
integration, context disposal, no loop, lazy chunks (grep the built entries),
i18n keys used = defined, untested rows, filemap rows, brand-check,
privacy-check. Design objections go to the handoff's "Flagged for user".

## Organisation

Shape: **disjoint subsystems once an interface is fixed**. Implementer 1 lands
the contract (step A). Implementers 2 and 3 then run in parallel in separate
worktrees (B: desktop, C: phone). Then one final reviewer. That is 3
implementers and 1 reviewer, the bound the user set. The main agent cherry-picks
each range onto `develop` in order (A, then B and C) and runs the gates on the
landed tree. Why: the desktop and phone hosts share nothing but the core and the
strings, which step A fixes first.

### Agent steps

| Agent | Plan step | Files |
|---|---|---|
| 1 | A | `package.json`, lockfile, `shared/model3d/*`, `src/lib/viewers/fileUtils.ts`, `src/lib/i18n/en.ts` (+ others if tests need), `src/lib/untested.ts`, `docs/help/*.md`, README line, `docs/filemap_frontend.md` |
| 2 | B | `src/components/embed/ModelView.tsx`, `fileViewer/lazyViewers.ts`, `FileViewerPane.tsx`, tests, filemap row |
| 3 | C | `mobile-web/src/components/ModelViewer.tsx`, `OutboxViewer.tsx`, phone CSS, tests, filemap row |
| Reviewer | all | whatever a confirmed bug needs |

## Step W — Parse in a Worker (follow-up, user's choice 2026-12-19)

Why: `parseModel` runs on the one webview's main thread, so a legitimate file
near the caps (a ~60 MB OBJ) stalls every tab for seconds, and a parse that
runs away cannot be stopped. Staffing (the user's choice): **one implementer,
then the safety evaluator re-checks.**

Fixed decisions:

- W1 **Same-origin worker file**, built by Vite from
  `new Worker(new URL("./parseWorker.ts", import.meta.url), …)` in the shared
  core. No blob worker, no CSP change: the desktop and the web page allow
  `worker-src 'self'`, and the phone's `script-src 'self'` covers a worker
  file. Every bundle that ships the viewer (desktop, web, phone) gets the worker
  as its own chunk, never in an entry chunk. Prefer Vite's default
  `worker.format` (`iife`, runs on the phone's `safari14` target); use `es` only
  if the build needs it. The main-thread `parse.ts` path no longer pulls the
  loaders into the viewer chunk where it can avoid it (they belong to the
  worker; the jsdom fallback may import them lazily).
- W2 **The API stays `parseModel` → `ParsedModel`.** It parses in the worker when
  `Worker` exists, else on the main thread as now (tests, jsdom). It never falls
  back to the main thread after the worker *ran*: a `ModelError` comes back as
  that error; a worker crash, a constructor throw, a load failure of the worker
  script, or a malformed reply all become `parse_failed`. A hostile file gets
  no second go on the UI thread.
- W3 **One worker per parse**, terminated on every exit path (success, error,
  `messageerror`, constructor throw, abort, timeout); a pre-aborted signal
  creates no worker. Add `signal?: AbortSignal` to `ParseOptions`: abort
  terminates and rejects. One `settled` flag; a late reply never rebuilds or
  resolves. A hard timeout of 60 s (`parse_failed`, detail "took too long")
  covers the worker *and* the main-thread texture decode; abort during decode
  disposes the half-built scene and revokes its URLs. Hosts pass a signal and
  abort it on cancel, unmount, a path change and a new load, including the
  desktop's reload `settle()` path (one AbortController per mount). The host
  calls `preventDefault()` on the worker's `error` event and never logs its
  message (S8). Tests count live fake workers: 0 after every path (the pdf.js
  Worker leak).
- W4 **The caller's buffer is not detached unless it says so.**
  `transfer?: boolean` in `ParseOptions`: true transfers the bytes into the
  worker; false (default) posts a copy. The phone never transfers (it hands its
  buffer to `onBytes` and re-parses it on remount; test `byteLength` is
  unchanged); the desktop transfers on both the load and the settle path. The
  byte cap is checked on the main thread before any copy or post. A reply
  array that aliases the transferred input buffer is copied before posting.
- W5 **All of the parse moves:** byte cap, preflight, the loaders, normals,
  the GLB flattening and the triangle/bounds re-count of `finish`. The worker's
  first lines, before three runs, remove `fetch`, `XMLHttpRequest`,
  `WebSocket`, `EventSource`, `navigator.sendBeacon`, `indexedDB`, `caches`,
  `BroadcastChannel`, `Worker`, `SharedWorker` and `importScripts` (the
  desktop's worker script gets no CSP header at all; on the phone and web a
  same-origin fetch would carry cookies); `BlobGate` stays as a second layer.
  The worker catches everything and replies with an error. The reply is plain
  data, **meshes only** (no lines or points):
  - per mesh: matrix (16 numbers), attributes `position`/`normal`/`uv`/`color`
    (typed array, itemSize, normalized; interleaved ones de-interleaved),
    index, one material index, and for an instanced mesh its instance matrices
    (16 × count). **No groups** (every mesh has one material), **no names, no
    `userData`** (structured clone does not dedupe strings: a 1 MB name on
    10 000 draw calls is ~10 GB).
  - materials: a whitelist of known properties of a closed set of classes;
    physical extensions (transmission, volume, clearcoat …) are dropped.
  - `images[]` once each (deduped by source), encoded bytes only; textures point
    at an image index and carry their sampler (wrap, filters), flipY,
    colorSpace, channel and KHR_texture_transform offset/repeat/rotation.
  - No `ImageBitmap`, no fetch, no `<img>` in the worker: capture the Blobs
    GLTFParser makes (a parse-scoped `URL.createObjectURL` shim or a
    `loadTexture` plugin), read their bytes, hand the parser a placeholder
    texture tagged with its image index.
  - All buffers go in the transfer list, deduplicated; the worker terminates
    as soon as the reply is posted.
  The main thread rebuilds the scene and decodes each image once through the
  existing `<img>` path (`BlobTextureLoader`/`BlobGate`, `img-src blob:`),
  revoking each blob URL right after its load or error. **A failed image
  decode is `parse_failed`.**
- W6 **The main thread does not trust the reply.** Before building, without a
  per-element walk, it refuses (`parse_failed`) anything outside:
  - message kind and the `ModelError` code set; `detail` cut to ~2000 chars
    before `new ModelError`; numeric fields finite.
  - per attribute: position 3, normal 3, uv 2, color 3/4; all the same count as
    position; Float32 for position/normal/uv, Float32 or normalized
    Uint8/Uint16 for color, Uint16/Uint32 index with count a multiple of 3; no
    Float64 or BigInt arrays; a real, undetached `ArrayBuffer` (not shared)
    with the view inside it. Realm-safe checks (`ArrayBuffer.isView`,
    `Object.prototype.toString`), not `instanceof`.
  - counts: vertices ≤ 3 × cap per mesh, meshes ≤ 10 000, triangles (computed
    from the arrays and instance counts, never read from a reply field) within
    the cap, the sum of distinct buffer sizes under a bound from the host caps.
  - matrices: 16 finite numbers within a magnitude bound; material index in
    range.
  - materials: class from the closed set; known keys only, read one by one
    (never `Object.assign`; structured clone keeps an own `__proto__`), each
    type- and range-checked (colors, opacity and alphaTest 0–1, side 0–2).
  - textures: wrap and filter values in three's constant sets, colorSpace in
    `""`/`srgb`/`srgb-linear`, channel 0–3, transform numbers finite and
    bounded.
  - images: re-sniff each image's header for its size (`sniffImageSize`);
    ≤ 8192 per side, ≤ 16 Mpx each, and the host's pixel budget counting each
    (image, sampler) pair as `checkGlbBounds` does. The Blob's mime comes from
    the sniffed magic (png/jpeg/webp), never from the reply or the file.
  - **New caps, in `checkGlbBounds` and the validator:** unique uploaded
    textures ≤ 256 on the desktop and ≤ 64 on the phone, materials ≤ 10 000.
  (WebGL bounds-checks index values itself; the worker's `checkGeometry` has
  already checked them.)
- W7 **Hosts change little:** pass `signal` (and `transfer` on the desktop).
  The reload backoff and the "changed · Reload" notice stay as they are.
- W8 **Phone offline:** the service worker caches lazy chunks at runtime (the
  `isAsset` branch of `sw.js`); `stamp-sw` precaches only the entry assets.
  The worker chunk is cached the same way as `ModelViewer-*.js` on the first
  online open, which a save needs anyway; test that its URL is under
  `/assets/`. As for the viewer chunk today, an app update purges that cache,
  so after an update an offline reopen needs one online open first.
- W9 **At most one parse at a time, desktop and phone**, behind an abort-aware
  queue; the queue wait does not count against the 60 s timeout. (One worker per
  parse would otherwise let N restoring tabs hold N × the caps; two parallel
  256 MiB parses were the largest remaining memory exposure.)
- W10 Tests: the worker's message handler is a plain exported function, tested
  directly (every format, a textured GLB, every `ModelError` code crossing
  back, the globals of W5 gone, the deep-node-chain test inside the handler);
  the hostile corpus run through handler → validate → rebuild, not only the
  main-thread path; the validator refuses each malformed shape in W6; the
  lifecycle cases of W3 and the queue of W9 with a fake `Worker`; hosts pass
  `signal`. Build check: grep the built bundles that the worker chunk exists
  per bundle (web `base` is `/desktop/`, phone `/`) and that `WebGLRenderer`
  and the loaders are in no entry chunk.

Not in scope: a long-lived worker pool, `OffscreenCanvas` rendering, any CSP
change, raising a cap. A worker does not isolate memory: in WebKit it is a
thread of the same web process, so an OS-level OOM still takes the window; the
caps, transfers both ways and the W9 limit are what bound it.

Safety pass 1 on this plan (2026-12-19) changed W1, W3–W6, W8 and added W9.

## Verification

Gates per AGENTS.md (frontend only: `npm run build`, `npm test`, `npm run
lint`, brand-check). Live click-through for the user afterwards:

1. Desktop: open a `.stl` from the side panel → it shows shaded and fitted;
   drag to orbit, wheel to zoom, right-drag to pan; Fit; Flat and Wireframe;
   Up toggles; Cut X/Y/Z with the slider and Flip; Measure two points shows a
   distance; Escape clears. Re-export the file → it updates in place.
2. Open a `.glb` with textures, a coloured `.ply` and an `.obj`.
3. Ask an agent to send an STL → the Reader's Data tab shows it.
4. Phone: Files library → the same STL → one-finger orbit, pinch, Cut sheet,
   Measure with taps; Save. Offline: reopen it from Offline files.
