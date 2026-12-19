# 3D model viewer — handoff

Plan: `docs/model_viewer_plan.md`. Each agent appends its section: shas,
choices, final API (step A), gotchas, gate status with test counts, and
"Flagged for user".

## Step A — core

Worktree `.claude/worktrees/agent-a13cd6256762db130`,
branch `worktree-agent-a13cd6256762db130`. Commits on top of `c76eaf23a`, in
order: `65cf69fe6` (core, dependency, viewer id, strings, docs), `27be05855`
(two Reader tests that used an STL as "no viewer shows" now use a `.blend`),
`bb0e23ac2` (header checks and no-uri GLB, first safety pass), `318b06faa`
(the full safety requirements), then the docs-only handoff commit.

### Final API (`shared/model3d`)

Import rules: **startup code (desktop `fileUtils`, phone `OutboxViewer`'s
routing) imports `shared/model3d/formats`, never `shared/model3d` (the index)**:
the index pulls `three`. Hosts' lazy chunks may import the index.

```ts
// formats.ts (three-free)
export type ModelFormat = "stl" | "obj" | "ply" | "glb";
export const MODEL_EXTENSIONS: readonly string[];            // [".stl", ".obj", ".ply", ".glb"]
export function modelFormatOf(name: string): ModelFormat | null;
export function formatLength(n: number): string;            // <= 4 significant digits; non-finite -> "—"

// errors.ts
export type ModelErrorCode = "no_webgl" | "parse_failed" | "compressed_glb" | "empty" | "too_large" | "context_lost";
export class ModelError extends Error { code: ModelErrorCode; detail?: string /* plain text, <= 200 chars */; triangles?: number; limit?: number; bytes?: number; byteLimit?: number }

// types.ts (type-only)
export type RenderMode = "smooth" | "flat" | "wireframe";
export type Axis = "x" | "y" | "z";
export interface ModelStats { triangles: number; vertices: number; size: [number, number, number] } // bounding box along the model's own X,Y,Z (not the up axis)
export interface StageColors { background: string; model: string; backFace: string; measure: string; grid: string } // CSS colour strings
export interface MeasureEvent { points: number /* 0|1|2 */; distance: number | null }

// cut.ts
export interface CutState { axis: Axis; at: number /* 0..1 */; flip: boolean }

// limits.ts
export type ModelHost = "desktop" | "phone";
export function modelTriangleCap(host: ModelHost, lowPower?: boolean): number;   // desktop 5M, phone 1.5M, lowPower -> min(.., 1M)
export function modelByteCap(format: ModelFormat, host: ModelHost, ascii?: boolean): number;
//   desktop: OBJ / ASCII STL / ASCII PLY 64 MiB, binary STL / PLY / GLB 256 MiB
//   phone:   text 24 MiB, binary 48 MiB.  ascii undefined = not known yet: OBJ is text, the rest get the binary cap
export function isAsciiModel(format: ModelFormat, bytes: ArrayBuffer): boolean;

// parse.ts
export interface ParsedModel { format: ModelFormat; object: Object3D; triangles: number; vertices: number; dispose(): void }
export interface ParseOptions { host?: ModelHost /* default "desktop" */; lowPower?: boolean; maxTriangles?: number /* tests */ }
export async function parseModel(bytes: ArrayBuffer, format: ModelFormat, options?: ParseOptions): Promise<ParsedModel>;
// parseModel itself enforces modelByteCap (with the real ascii answer) and modelTriangleCap(host, lowPower).
// throws ModelError: too_large (bytes/byteLimit, or triangles/limit) | parse_failed | compressed_glb (detail = extension) | empty

// stage.ts
export interface StageOptions {
  colors: StageColors; maxTriangles: number;
  lowPower?: boolean;                 // antialias off, pixel ratio 1
  touch?: boolean;                    // a pick must also be lifted within 600 ms
  onMeasure?: (m: MeasureEvent) => void;
  onError?: (e: ModelError) => void;  // "context_lost": the GPU took the WebGL context; the stage stops drawing
  createRenderer?: RendererFactory;   // test seam only
}
export class ModelStage {
  constructor(canvas: HTMLCanvasElement, options: StageOptions);   // throws ModelError("no_webgl")
  readonly upAxis: "y" | "z";         // getter
  readonly mode: RenderMode;          // getter
  show(model: ParsedModel, keepView?: boolean): ModelStats;        // throws ModelError("empty" | "too_large")
  fit(): void;
  setMode(mode: RenderMode): void;
  setUpAxis(axis: "y" | "z"): void;
  defaultUpAxis(format: ModelFormat): "y" | "z";
  setCut(cut: CutState | null): void;
  setMeasuring(on: boolean): void;
  clearMeasure(): void;
  setColors(colors: StageColors): void;
  setActive(visible: boolean): void;
  resize(): void;
  dispose(): void;
}
```

**Host call shape** (desktop shown; the phone passes `"phone"`):

```ts
const host = "desktop", lowPower = document.documentElement.hasAttribute("data-software-paint");
if (fileSize > modelByteCap(format, host)) -> too_large card (optional early check; parseModel repeats it)
const model = await parseModel(bytes, format, { host, lowPower });
const stage = new ModelStage(canvas, { colors, maxTriangles: modelTriangleCap(host, lowPower), lowPower, onMeasure, onError });
```

`too_large` has two shapes: **by triangles** (`err.triangles`, `err.limit`; text
`modelView.error.too_large`) and **by file size** (`err.bytes`, `err.byteLimit`;
text `modelView.error.too_large_bytes` with `{size}` and `{limit}`, which the
host formats). Branch on `err.byteLimit !== undefined`.

`shared/model3d/index.ts` also re-exports `cutPlane`, `cutPosition`,
`Measurement`, `distanceBetween`, `isPick`, `PICK_SLOP_PX`, `TAP_MAX_MS`,
`createWebGLRenderer`, `BlobGate`, `BlobTextureLoader`, `createGltfLoader`, `countGeometry` and the types `StageRenderer`, `RendererFactory`,
`MeasureReading`, `Vec3`. Hosts need none of them.

### What differs from the plan's API, and the semantics hosts rely on

- **`show()` takes ownership of the `ParsedModel`, also when it throws**
  (`empty`, `too_large`): it is disposed. Never reuse a model after `show`. A
  model that is parsed but never shown (the host unmounted in between) must be
  freed by the host with `model.dispose()`. `parseModel` itself already
  disposes what it built when it throws.
- **`show(model, keepView=false)` resets** mode to smooth, up axis to
  `defaultUpAxis(format)` (Z for STL/PLY, Y for OBJ/GLB) and removes the cut;
  the host mirrors that in its toolbar state (read `stage.mode`,
  `stage.upAxis`). **`show(model, true)`** (disk reload of the same file) keeps
  camera, mode, up axis and cut (cut re-applied to the new bounds). A
  measurement is cleared by every `show`, and by `setUpAxis`.
- `onMeasure` fires on every pick, on `clearMeasure`, when `show`/`setUpAxis`
  drop a measurement while measuring is on, and when `setMeasuring(false)`
  removes one. `setMeasuring(false)` clears the picks.
- **Escape is the host's**: the stage listens to pointers only, no keys. A
  host adds a keydown handler (while measuring) that calls `clearMeasure()`.
- **Sizing**: the stage observes the canvas element itself with a
  `ResizeObserver` and sizes the renderer from `canvas.clientWidth/Height` with
  `updateStyle=false`. The host's CSS must give the canvas its box
  (`display:block; width:100%; height:100%`) and must not set width/height
  attributes. The cursor (`crosshair`) is set on the canvas while measuring.
- **Cut axes are the model's own X/Y/Z** (the same ones `ModelStats.size` is
  in), whatever the up toggle says. `at` 0..1 across the box; unflipped keeps
  the high side.
- Distances are in model units (no unit claimed).
- Draw coalescing uses the global `requestAnimationFrame`/`cancelAnimationFrame`.
- `setActive(false)` cancels the pending frame and records a catch-up; no frame
  is drawn while inactive.
- The core lights the model with a hemisphere light plus a directional light on
  the camera (intensities 1.2 / 2.4). **They were not tuned by eye: nothing was
  run live.** A floor grid (colour `grid`) sits under the model.

### Hostile input (the coordinator's safety requirements, all built and tested)

A model file is attacker-controlled. Tests: `shared/model3d/hostile.test.ts`
(and `stage.test.ts` "hostile models at show()", "context loss").

1. **PLY** (`preflight.ts checkPly`): the whole header is parsed. Refused as
   `parse_failed`: an element with no properties, an unknown `format` or a
   version other than 1.0, an unknown header line, a bad property or list type
   (list count must be an integer type), property/element outside place, more
   than 16 elements or 256 properties, a header over 64 KiB or without
   `end_header`, and `sum(count x minimum body bytes)` beyond the body length
   (binary: fixed property sizes plus each list's count; ASCII: one byte per
   property). Faces over the triangle limit, or vertices over 3x it:
   `too_large`. After the parse, `finish()` refuses any index at or past the
   vertex count and any non-finite coordinate (`parse_failed`, all formats).
2. **GLB textures**: the stock `ImageBitmapLoader` would `fetch()` a blob URL
   (blocked by `connect-src`), so `createGltfLoader()` registers a plugin that
   swaps `parser.textureLoader` for `BlobTextureLoader` (a `TextureLoader`,
   i.e. an `<img>`, covered by `img-src blob:`). No CSP is widened. The loader's
   `LoadingManager` is `BlobGate.manager`: its URL modifier passes only blob
   URLs the texture loader registered and **throws** for everything else (never
   returns `''`). A GLB with a `uri` on any buffer or image is refused
   up front. The gate revokes every blob URL in a `finally`.
3. **GLB bounds** (`checkGlbBounds`, before the loader runs): one buffer at
   most, inside the BIN chunk; every bufferView inside it; every accessor has a
   valid type/component, `count x item x bytes` (with byteStride) inside its
   view, and no accessor without a bufferView unless sparse (and zero-fill
   <= 32 MiB); accessor count <= 3x the triangle limit. Images: mime must be
   png/jpeg/webp (ktx2, avif, ... refused), size sniffed from the bytes
   (`sniffImageSize`: PNG IHDR, JPEG SOF, WebP VP8/VP8L/VP8X); side <= 8192,
   one image <= 16 Mpx, all together <= 64 Mpx. Scene: nodes and meshes <=
   10 000; an iterative walk of all scenes counts triangles with node
   multiplicity and `EXT_mesh_gpu_instancing` counts (`too_large` past the
   limit) and draw calls (<= 10 000, `parse_failed`), node depth <= 256, visits
   <= 100 000 (this also ends a cycle). The path multiplicity is a safe-side
   count: the loader keeps one parent per node. After parsing, `finish()` and
   `show()` count again from the real scene, an instanced mesh by its
   `count`.
4. **GLB scene**: only `isMesh` objects survive. `flattenMeshes` puts them in
   one flat group at their world pose (a `SkinnedMesh` becomes a plain `Mesh`),
   drops lights, cameras, lines, points and the other scenes (disposing them);
   animations are never read. Recursion over a hostile tree is avoided (all
   walks are iterative; depth is capped at 256 before the loader runs); `show()`
   wraps its traversals in try/catch (a RangeError becomes `parse_failed` and
   frees the model). The `Promise` around `GLTFLoader.parse` stays (it throws
   synchronously for some extensions). Tested: a 3000-deep node chain
   (`parse_failed`), a 60 000-deep scene handed to `show()`, a cycle, a
   camera node, 10 001 nodes. Not tested: a real skinned mesh.
5. **Byte caps**: `modelByteCap` / `modelTriangleCap` / `isAsciiModel` above;
   `parseModel` checks the byte cap before any loader or preflight, and
   `lowPower` lowers the triangle cap to 1 M in both `parseModel` and the
   stage (`min(maxTriangles, 1_000_000)`).
6. **Stage**: `dispose()` already disposed controls (OrbitControls removes its
   document listeners), disconnected the `ResizeObserver`, cancelled the
   pending frame; blob URLs are revoked by the gate and bitmaps `close()`d by
   `disposeMaterial`. New: a `webglcontextlost` listener (`preventDefault`,
   then `onError(ModelError("context_lost"))` once, drawing stops); removed at
   dispose before `forceContextLoss`.
7. **`ModelError.detail`** is plain text, control characters replaced by
   spaces, at most 200 characters (`cleanDetail`).

New error code: **`context_lost`** (i18n `modelView.error.context_lost`). New
i18n key besides it: `modelView.error.too_large_bytes`. No code for "external
reference": it is `parse_failed`.

### i18n keys (en/de/es/fr/it all written; parity test green)

`viewerType.model` ("3D model"), `viewerLabel.model` ("3D model viewer", the tab
hover card), and the block `modelView.*`: `fit`, `mode.smooth`, `mode.flat`,
`mode.wireframe`, `up` ("Up: {axis}"), `cut`, `cutAxis` ("Cut along {axis}"),
`cutFlip`, `cutOff`, `measure`, `measureHint`, `measureHintTouch`, `distance`
("Distance {value}"), `measureClear`, `size` ("{x} × {y} × {z}"), `triangles`
("{count} triangles"), `stlUnits`, `error.no_webgl`, `error.parse_failed`,
`error.compressed_glb`, `error.empty`, `error.too_large` ("{count} triangles is
more than the viewer draws ({limit})"), `error.too_large_bytes` ("This file is
{size}, more than the viewer opens ({limit})"), `error.context_lost`. A host
picks `modelView.error.<code>` (and `too_large_bytes` for a byte-cap
`too_large`). `ModelError.detail` is for logs and tooltips only: plain text,
at most 200 characters.
Formatting `{count}`/`{limit}` (thousands separators) is the host's job.

### Untested register: B and C must add their own rows

The register audit (`scripts/untested.mjs check`, run by
`UntestedRegistry.test.ts`) fails on a row nothing uses, so step A could only
add **`viewer.model`**, which the placeholder branch in `FileViewerPane`
renders (`<UntestedTag id="viewer.model" />`; B keeps a pill with that id in
`ModelView`). B adds `viewer.model.cut` and `viewer.model.measure` together
with their pills, C adds `mobile.outbox.model` with its pill. Ready-made rows
(paste into `src/lib/untested.ts`, after `viewer.tensorboard.live` and
`mobile.outbox.media`):

```
"mobile.outbox.model": { area: "mobile", what: "OutboxViewer · An .stl, .obj, .ply or .glb opens in a 3D viewer (picked by file name): one finger orbits, two pinch and pan, Fit / Smooth·Flat·Wireframe / Up / Cut (sheet: axis, slider, Flip) / Measure (tap two points) in the bar below, size and triangles shown; past 1.5 M triangles, a compressed GLB or no WebGL shows the no-preview card with Save; the file is kept for Offline files like any other opened one; the iPad split layout works" },
  "viewer.model.cut": { area: "viewers", what: "3D model viewer · Cut: one clipping plane on X, Y or Z with a slider across the bounding box, Flip, and Off; back faces turn a darker tone while cutting so the cut reads" },
  "viewer.model.measure": { area: "viewers", what: "3D model viewer · Measure: click two points on the surface for a line, two dots and the distance in model units; a third click starts over, Escape or Clear removes it; a drag is an orbit, not a pick" },
```

### Step B placeholder

`FileViewerPane.tsx` has a `viewer === "model"` branch rendering a bare
`ViewerHeader` (open-externally button) plus the `viewer.model` pill. B
replaces it with the lazy `ModelView`. `TabHoverCard`'s `VIEWER_LABEL_KEY`
already has `model`.

### Choices

- Normals: STL (and OBJ/PLY without normals, non-indexed, up to 500k triangles)
  get creased normals (`toCreasedNormals`, 30 degrees) so Smooth looks round on
  curved parts and crisp on a cube's edges; above 500k triangles face normals
  (STL) / `computeVertexNormals` are kept. Flat uses `flatShading`.
- OBJ: the file's `.mtl` is never loaded; its meshes get the neutral material.
  PLY points-only files (no faces) are `empty`. A PLY not starting with `ply`
  is `parse_failed` (the loader would otherwise return an empty geometry).
- GLB: refused (`compressed_glb`, `detail` = the extension) when
  `extensionsUsed` or `extensionsRequired` names `KHR_draco_mesh_compression`,
  `EXT_meshopt_compression` or `KHR_texture_basisu`. Not-a-GLB or a bad header
  is `parse_failed`.
- Back faces while cutting: a second `BackSide` `MeshBasicMaterial` mesh child
  per plain mesh (skipped for instanced/skinned). A GLB material that is
  already `DoubleSide` shows no darker back.
- Imports use `three/addons/...` (the package's export alias).
- `shared/model3d/testModels.ts` builds STL/OBJ/PLY/GLB files in code for the
  tests only (no fixtures); a host's tests can use it.
- Docs: help row in `files-and-viewers.md`, a "3D models" paragraph in
  `mobile.md`, README's viewers sentence names 3D models (README has no
  "Native viewers" list any more, so there was no list to add a line to), the
  filemap row, and `agent-clis.md`'s example of "a file no viewer shows" no
  longer uses an STL.

### Gotchas

- Vitest's jsdom realm: `TextEncoder().encode(..).buffer` is not an instance of
  the jsdom `ArrayBuffer`, and `PLYLoader`/`STLLoader` `instanceof`-check it.
  Tests build buffers with `textBuffer()` in `testModels.ts`. Real browsers are
  fine.
- `three` is only imported from `shared/model3d/{parse,stage,cut}.ts` and the
  index (`limits.ts`, `preflight.ts`, `errors.ts`, `types.ts`, `formats.ts` are
  three-free, so `formats` and `limits` are safe in startup code). `fileUtils.ts` imports `shared/model3d/formats` (three-free). The
  phone must do the same for `modelFormatOf`.
- The desktop `tsconfig.json` only includes `src`, so `shared/model3d` is
  type-checked through whatever `src` imports (today `formats.ts` only; B's
  `ModelView` pulls the rest in). The phone tsconfig is ES2022, the desktop
  ES2020: the core compiles under both (checked against the desktop's). Test
  files were type-checked separately (no `.at()`, which ES2020 lacks).
- STL smooth vs flat look the same on a cube by design (creased normals keep
  hard edges); the difference shows on curved parts.
- Two existing tests used an `.stl` as "a file no viewer shows" (Reader's
  Files: `SteeringReaderFiles`, `TerminalReaderToolbar`); they now use a
  `.blend`. B should re-check the Reader's Data tab (`ViewlessFile` no longer
  catches the four extensions) since A only changed the id resolution.
- STLLoader cannot read an ASCII STL under 84 bytes (it throws a RangeError):
  such a file reports `parse_failed`.

### node_modules dirs added (copy into the main checkout)

`three`, `@types/three`, `@types/stats.js`, `@types/webxr`, `@dimforge/` (holds
`rapier3d-compat`), `@tweenjs/` (holds `tween.js`), `meshoptimizer`. Installed
with `npx npm@11.21.0 install --save-exact three@0.187.0` and
`... --save-dev @types/three@0.187.0 --ignore-scripts`. The lockfile diff is
only those packages (+58 lines), and `npm@11.21.0 ci --dry-run
--ignore-scripts` passes. `fflate` (a peer of `@types/three`) was already in
the tree.

### Gates (`scripts/gates-job.sh start --base c76eaf23a`, run on `318b06faa`)

PASS: brand, whitespace, lint (0 errors; the one `FileViewerPane` exhaustive-deps
warning was already there), `npm run build` (tsc + desktop, mobile, web
bundles), vitest `--changed c76eaf23a` (15752 tests passed, 0 failed; of them
`shared/model3d`: 5 files, 97 tests), clippy x3, `cargo test -p tabtivity -p
app-serverd`. **One failure outside my change:** `cargo test ... --test
server_secrets` failed in `terminal::pty_child::tests::signals_and_open_files_match_the_portable_pty_spawn`
(fds 224, 236, 63 leaked into the child while the vitest gate ran beside it).
`src-tauri` has no diff against the base, the same test passed in my first
full run and passes alone when rerun. Treat as the known load flake. Also
`scripts/privacy-check.sh` passed (run on the first commit).

### Flagged for user

- Lighting intensities, grid, dot size and camera framing are untuned (nothing
  ran live); expect small visual tweaks.
- Smooth vs Flat are visually identical on flat-faced parts (creased normals).
- The register rows for cut/measure/phone are added by B/C, not A (see above).

## Step B — desktop

Worktree `.claude/worktrees/agent-a2db9e1b20ca9a28f`, branch
`worktree-agent-a2db9e1b20ca9a28f`, on top of `3155d01da` (step A). Code commit
`ae32fd89b` (ModelView, lazy dispatch, colours helper, CSS, i18n key, register
rows, tests, help/filemap rows); the handoff commit follows it. Nothing under
`mobile-web/` or `src-tauri/` was touched.

### What was built

- `src/components/embed/ModelView.tsx` (lazy in `fileViewer/lazyViewers.ts`;
  `FileViewerPane`'s `viewer === "model"` branch now renders it, the step-A
  placeholder and its now-unused imports are gone). Not in `TEXT_SOURCE_VIEWERS`.
  Also exports `ModelErrorCard`.
- `src/lib/viewers/modelColors.ts`: `readStageColors(host)` resolves the theme
  variables (`--bg-main` background, `--accent` model, darker accent = back faces,
  `--warning` measure, `--border-color` grid) through a probe element's computed
  `rgb(...)`, with hex fallbacks; `sameColors`. Type-only import of the core, so
  it adds nothing to the startup chunk. Only `ModelView` imports the core's index
  (and it sits in the lazy chunk); `fileUtils` still imports `shared/model3d/formats`.
- Load: `fileSize` check against `modelByteCap(format, "desktop")` first (a known
  oversize file is never read), `readFileBytes`, `parseModel(.., {host:"desktop", lowPower})`,
  then `new ModelStage` and `show`. `lowPower` is read once per stage from
  `data-software-paint` (not followed at runtime).
- Error card per code (`modelView.error.<code>`), `too_large` by `byteLimit !== undefined`
  (bytes text, sizes through `formatBytes`) else by triangles (count/limit with
  `toLocaleString`). `context_lost` arrives via the stage's `onError`, which
  disposes the stage. Read failures (not a `ModelError`) show the usual
  `describeFileErrorKey` line. `detail` is plain text in a `.file-viewer-error`
  div, cut to 200, never in an attribute. The card's button reuses
  `viewerCrash.openExternally`.
- Toolbar (one `file-viewer-zoom` group in the header): Fit, `ModeToggle`
  Smooth/Flat/Wireframe, "Up: Z/Y" toggle, Cut (toggle; when on: X/Y/Z segmented
  with `modelView.cutAxis` titles, 0..1 slider step 0.005, Flip; the toggle's title
  is `modelView.cutOff` while on), Measure (toggle; hint or `Distance …`, Clear once
  a point exists; a window Escape listener only while measuring and visible,
  skipped for `defaultPrevented`), then size and triangles (tooltip
  `stlUnits` only for STL). Pills: `viewer.model` at the start, `viewer.model.cut`
  and `viewer.model.measure` on their buttons. No pointer or mouse listener of
  the host's own on the canvas: picking is the core's.
- State pushed to the stage directly from handlers (no effects). After a new file
  the host mirrors the stage (`stage.mode`, `stage.upAxis`) and resets cut/measure.
- Reload: `useDiskReloadPoll(path, scope, settle, {enabled: ready})` only reports
  an mtime change. `settle()` then samples (mtime, size), waits 1.5 s
  (`DISK_RELOAD_POLL_MS`), samples again and loops until both held still, then
  re-reads (the byte cap is re-checked on the new size) and `stage.show(model, true)`.
  Skipped while hidden (sets a stale flag, `visible` effect resumes). A change that
  lands during a settle sets `againRef` so none is lost. A failed re-parse keeps the
  stage and shows a `file-viewer-status-line` notice (new key `modelView.reloadFailed`,
  all five languages). A path change or unmount bumps a generation counter that
  drops any in-flight settle (a model parsed late is disposed).
- Theme: a `MutationObserver` on `<html>` (`data-theme`, `data-ui`, `data-calm`,
  `class`, `style`) re-reads the colours and calls `setColors` only when they differ.
- Canvas is always mounted (hidden under a card) and keyed by path, so a path
  change always finds its element; `.model-view-*` CSS in `viewers.css`.
- Reader's Data tab: needs no change: `TerminalReaderFiles` resolves through
  `internalViewerFor`, which now returns `"model"`, so it renders `FileViewerPane`
  and `ViewlessFile` no longer shows these four. A new test in
  `TerminalReaderToolbar.test.tsx` covers a sent `.stl`. Stale comments naming an
  STL as the viewless example now say `.blend`. No other test assumed an STL.
- Docs: help row in `files-and-viewers.md` extended (Escape, reload keeps the view,
  failed reload notice); filemap rows: new `embed/ModelView.tsx`, and the Reader row
  no longer calls an STL viewless. Untested rows `viewer.model.cut`, `viewer.model.measure`
  added.

### Tests (all green)

`src/__tests__/viewers/ModelView.test.tsx` (32, core mocked): dispatch per extension
(format and `host: "desktop"` passed), size/triangles and the STL-only tooltip, pills,
every error code card incl. both `too_large` shapes (byte shape never reads the
bytes, OBJ capped at 64 MB), `context_lost` via `onError`, read failure, hostile
`detail` as text only (no `<img>`, no `title`), 200-char cut, dispose on unmount and
on path change, a model parsed after unmount is disposed, hidden pane to
`setActive`, toolbar to stage calls, measure hint/distance/Clear/Escape, no host
pointer listeners, reload: waits for a still file, keeps the previous model and
shows the notice on a failed parse, refuses an oversize new file unread, skips while
hidden and catches up, drops a pending reload on path change.
`ModelViewPane.test.tsx` (4): `FileViewerPane viewer="model"` per extension reads bytes
not text. `ModelViewPick.test.tsx` (1): the REAL core with a fake renderer: a move
and a drag pick nothing, a click picks, two give a distance, Escape clears.
`TerminalReaderToolbar.test.tsx` +1.

### Gotchas

- With a fake renderer the camera's `matrixWorld` is only brought up to date by the
  fake `render`; the real `WebGLRenderer.render` does this, so a pick after an orbit
  needs a draw first (true in the browser, as every orbit requests one). The pick test's
  fake renderer does it.
- jsdom resolves no custom property through `getComputedStyle`, so the colour helper
  falls back to its hex defaults there; the theme-change test only checks that the
  observer runs without error. The real colours are unchecked live.
- ESLint `exhaustive-deps` flags `ref.current` read in a cleanup; the generation
  counter is a `{n}` object grabbed in the effect body to keep the warning count
  unchanged.
- `ModelStage.show()` frees the model when it throws, so the host nulls its own
  reference before calling it; a parse finished after unmount is freed by the host.

### Gates (`scripts/gates-job.sh start --base 3155d01da` on `ae32fd89b`)

All passed: brand, whitespace, lint-fe, clippy x3, `npm run build` (tsc and the
desktop, mobile and web bundles), vitest `--changed 3155d01da`, `cargo test -p
tabtivity -p app-serverd`, the daemon's test run (no pty_child flake this time).
The job log prints no per-test totals; my own files: 37 new viewer tests plus 1
Reader test, all passing alone. `scripts/privacy-check.sh` passed. The lazy-chunk
claim (no `WebGLRenderer` in the entry chunks) was NOT grepped in the built
output: only `ModelView` (lazy) imports the core's index; the reviewer should check.

### Flagged for user

- Colours are untuned: the model is the theme accent, back faces a darker accent,
  the measure marks `--warning`, the background `--bg-main`; nothing was seen live.
- `lowPower` is read when a file opens, not followed if the setting changes.
- The theme observer watches `style`, which may fire often; it only re-reads when a
  stage exists and does nothing when the five colours are unchanged.
- Escape clears the measurement from a window listener while a model pane is visible
  and measuring, so Escape in another visible pane also clears it.
- A big file is parsed on the main thread (the core's caps are the only protection).


## Step C — phone

Worktree `.claude/worktrees/agent-a78f113d2a032edbc`, branch
`worktree-agent-a78f113d2a032edbc`, on top of `3155d01da` (step A). Commits:
`de1bff724` (the viewer), then the docs-only handoff commit. Files:
`mobile-web/src/components/ModelViewer.tsx` (new, the lazy chunk),
`mobile-web/src/components/modelReason.ts` (new, three-free), `OutboxViewer.tsx`,
`mobile-web/src/style.css`, `src/lib/untested.ts` (`mobile.outbox.model`),
`docs/help/mobile.md`, `docs/filemap_frontend.md`,
`src/__tests__/mobile/MobileModelViewer.test.tsx` (31 tests). No desktop file,
no new i18n key (every string was in A's set), no backend change.

### Choices

- **Routing**: `OutboxViewer` imports only `shared/model3d/formats` and
  `limits` and `./modelReason` (all three-free); `ModelViewer` is behind a
  `React.lazy` (the scanner's pattern: a chunk that does not arrive becomes a
  `chunk_failed` card with Retry, and is forgotten so the next open asks
  again). `modelFormatOf(file.name)` decides, not `file.kind`, **and it also
  outranks the `text/*` branch**: `isText` is now `kind text/* && !modelFormat`,
  because the host's MIME guess can call an `.obj` text (it would have been
  shown as source). The model branch sits after picture and media, before the
  card.
- **Byte cap before any fetch**: `file.size > modelByteCap(format, "phone")`
  (48 MiB binary, 24 MiB OBJ; an STL/PLY not yet known to be ASCII gets 48,
  `parseModel` repeats it with the real answer) goes straight to the card with
  `too_large_bytes`. It is tighter than `viewLimits` (200 MiB local, 24 MiB
  remote); `limits.show` is also required.
- **Bytes**: one `fetch(url, { cache: "no-store" })` (S6) or `offline.bytes`.
- **Keeping offline reads the file once**: the viewer hands the fetched bytes
  up (`onBytes` -> `keepOpened`), and `useKeepOpened` is switched off for a
  model that is drawn (`drawsModel`), so a 48 MiB file is not downloaded twice.
  A model refused by the byte cap (card path) is kept by `useKeepOpened` like
  any no-preview file. `settled` (which gates Share's prefetch) is true once the
  model is drawn or failed.
- **Failures** are plain data (`ModelFailure`, `modelReason.ts`): the core's
  `ModelError` fields plus two host codes, `fetch_failed` and `chunk_failed`
  (both read `mobile.outbox.error`, with Retry). `OutboxViewer` draws the
  existing no-preview card with the translated reason and Save. Both
  `too_large` shapes are mapped (by `byteLimit !== undefined`). `detail` is one
  extra `<small>` of React text, cut to 200, never an attribute.
- **Gestures**: the stage is `touch: true`; OrbitControls sets `touch-action:
  none` on the canvas. I did **not** `stopPropagation` pointer events on the
  stage: OrbitControls keeps its move/up listeners on the document, so a stop at
  React's root would break dragging. The swipes were checked instead: the project
  screen's focus swipe ignores `[role=dialog]` (the viewer has it), the project
  wheel's two-finger turn ignores `.outbox-viewer`, `FilesLibrary`'s swipe-up
  only counts a start in its left third (<= 160 px) and the paned viewer starts
  at 40%, and the step arrows and the viewer's swipe exist only for pictures.
  Only `wheel` is stopped on the stage. Escape (while measuring) clears, for an
  iPad keyboard.
- **Cut sheet**: a modeless sheet using the `.option-sheet` look, absolutely
  placed at the foot of the stage (not `position: fixed`, so the iPad `paned`
  layout keeps it in its pane and the model stays visible and live while the
  slider moves); closes on its own Back layer. Axes are the model's own X/Y/Z.
  Mode is one button that steps Smooth -> Flat -> Wireframe (its label is the
  current mode). Measure shows `measureHintTouch`, then the distance and Clear
  (a strip under the size line).
- **`paned`** needs nothing in the component: the stage observes its own canvas.
  `visibilitychange` -> `stage.setActive`. `dispose()` is the effect cleanup, so
  it runs on close, on a new `url` (a step) and on unmount; a model parsed after
  the cleanup is disposed in the effect itself.
- Colours are fixed dark constants in `ModelViewer.tsx` (the phone's viewer is
  always dark); lighting and grid are the core's.

### Gotchas

- `React.lazy` only caches the chunk in the service worker's `/assets/` cache
  after it was fetched once, so a kept model reopened offline on a build whose
  viewer chunk was never loaded shows the `chunk_failed` card with Save.
- The test mocks `shared/model3d` (parse and `ModelStage`; the rest real) with
  `vi.mock` + `importOriginal`; the real `ModelError` is used for the mapping.
- `npm run build` runs `mobile:bundle` (into the git-ignored `mobile-dist/`);
  the sidecar's "EMBEDDED MOBILE PWA IS STALE" notice after a commit is that
  and is expected: the main agent's `mobile:bundle` at landing is the real one.

### Chunk check (`npm run build`)

Phone entry `mobile-dist/assets/index-DCKRQPMH.js` (3.32 MB, the same order as
before): 0 hits for `WebGLRenderer`, `OrbitControls`, `GLTFLoader`, `STLLoader`,
`PLYLoader`. The only file in `mobile-dist`, `web-dist` and `dist` that holds
`WebGLRenderer` is the lazy `mobile-dist/assets/ModelViewer-4r27K0x3.js`
(692,586 bytes, 173,007 gzipped; three plus the core). (Desktop's chunk is B's.)

### Gates

`scripts/gates-job.sh start --base 3155d01da`, run on `de1bff724`: all green and
on the first run (brand, whitespace, lint 0 errors, clippy x3, `npm run build`,
vitest `--changed`, `cargo test -p tabtivity -p app-serverd`, the daemon's
`test-dlib`); no load-flake failure this time. The job's log does not print
vitest counts: my own runs were the new file 31/31 and `src/__tests__/mobile` +
the untested-register test 3612/3612. The only edit after the run is this
handoff (the job noted "tree changed while they ran"). `scripts/privacy-check.sh`
passed (also in the commit hook).

### Flagged for user

- Nothing was run live: the bar's look and size, the Cut sheet's height over a
  small phone, the orbit feel against the page's other gestures (an iPad in
  `paned` especially) and the pick tolerance on a real finger are untuned.
- Smooth vs Flat is identical on flat-faced parts (A's creased normals).
- The MIME `text/*` override (an `.obj`/`.ply` the host calls text now opens as
  a model, not as source) is a behaviour change to the text branch.

## Review

Final reviewer, worktree `.claude/worktrees/agent-a190fd10ae2d86840`, branch
`worktree-agent-a190fd10ae2d86840`, on top of `a0b4dd6ad` (steps A, B, C).
Every fix is a commit with a regression test that fails without it (checked by
reverting the fix).

### Bugs fixed

| # | Bug | Fix commit | Test |
|---|-----|-----------|------|
| R1 | Desktop: a cancelled load (older path) that failed late set `stageRef` to null, killing the toolbar of the file now on screen | `3e36e8349` | `ModelView.test.tsx` "a cancelled load that fails late..." |
| R2 | Desktop: the reload settle loop sampled mtime/size every 1.5 s for as long as a deleted file stayed gone | `4960f22f0` | "stops sampling when the file vanishes mid-settle" |
| R3 | Phone: `OfflineFiles` passes a fresh `offline` object per render, so `OutboxViewer` minted a new blob URL and the viewer reloaded onto a canvas whose context the old stage had force-lost | `45db46d41` | `MobileModelViewer.test.tsx` "a re-render of the parent with a fresh offline object..." |
| R4 | Desktop: a stage disposed (context force-lost) and a new one on the same canvas (scope change, same path) draws nothing; canvas now keyed by scope + path (also H2) | `331d2435a` | "a new scope for the same path gets a fresh canvas" |
| R5 | S5: an ASCII PLY pushed `format ascii` past byte 512 behind comments and got the 256 MiB binary cap (also B8) | `c48264b71`, finished in `86b16bf3a` (format now from the validated header) | `hostile.test.ts` "caps" |
| B1 | ASCII STL quadratic in STLLoader's regexes (80k `solid ` = 10 s) | `86b16bf3a` | "an ASCII STL of repeated keywords is read in linear time" (< 200 ms) |
| B2 | GLB chunk differential: loader reads the last JSON chunk, preflight the first | `86b16bf3a` | "a GLB with a second JSON chunk..." |
| B3 | PLY header lone-CR smuggling of an element | `86b16bf3a` | "a lone CR in a PLY header..." |
| B4 | OBJ had no count preflight (fan faces, 100k groups) | `86b16bf3a` | "an OBJ is counted before the loader builds it" |
| B5 | GLB amplification: overlapping bufferViews, accessor totals, morph targets, >8 attributes; loaded geometry now keeps only position/normal/uv/color/index | `86b16bf3a` | "bufferViews that overlap...", "morph targets are budgeted...", "a small morph target is read..." |
| B6 | PLY other elements uncapped | `86b16bf3a` | "PLY elements the loader would walk..." |
| B7 | STL `SOLID`: preflight lowercased, loader is case-sensitive; both use the loader's rule now | `86b16bf3a` | "an STL that says SOLID in capitals..." |
| B9 | GLB texture uploads counted per (image, sampler); phone budget 16 Mpx (host threaded through `parseModel`) | `86b16bf3a` | "textures count once per image and sampler..." |
| B10 | `KHR_meshopt_compression` added to the compressed extensions | `86b16bf3a` | "KHR_meshopt_compression is a compressed GLB" |
| B11 | Node count no longer refuses big assemblies: only mesh nodes count to the 10 000 draw-call cap; 200 000 nodes / 400 000 visits | `86b16bf3a` | "a big assembly of empty nodes..." |
| H1 | Desktop reload storm: next automatic reload waits 10x the last read+parse; a parse over 1 s shows "The file changed on disk. Reload" (new key `modelView.changed`, five languages) | `d47a69100` | "a slow parse turns the next change into a Reload button", "waits ten times..." |
| H2 | Phone canvas keyed by source (desktop in R4) | `d47a69100` | "a different file in the same viewer gets a fresh canvas" |
| H3 | Desktop Escape clears a measurement only when the event is inside the viewer (canvas has `tabIndex=-1` so a click focuses it) | `d47a69100`, `f16511e7c` | "shows the hint, then the distance..." |

Notes: B8 is the same code as R5. A second JSON chunk placed *before* BIN was
already refused by the old code; the working repro puts it after the BIN chunk.

### Chunk check (`npm run build`, built at `a0b4dd6ad` plus the early fixes)

`WebGLRenderer` appears only in lazy chunks: `dist/assets/ModelView-*.js`,
`web-dist/assets/ModelView-*.js`, `mobile-dist/assets/ModelViewer-*.js`. Neither
`dist/assets/index-*.js` (desktop entry) nor `mobile-dist/assets/index-*.js`
holds it and no `modulepreload` names those chunks. The strings `DRACOLoader`,
`KTX2Loader`, `MeshoptDecoder` appear inside the ModelView chunk only as
three.js's own GLTFLoader option names (no module import, no `WebAssembly`);
nothing imports `MTLLoader` or `three/examples/jsm/libs/*`.

### Checked and fine

i18n keys all exist in en and parity tests pass; register rows `viewer.model`,
`viewer.model.cut`, `viewer.model.measure`, `mobile.outbox.model` exist and are
used; filemap rows present; brand-check and privacy-check pass; no new `any`;
no new lint warnings; no rAF loop (only the coalesced draw in `stage.ts`); no
draw while hidden; picks only on pointer-up.

### Gates

`scripts/gates-job.sh start --base a0b4dd6ad` on the code tip (all code commits, before this docs line): all PASS: brand, whitespace, lint-fe, clippy x3, `npm run build`, vitest `--changed` (this includes the rebuilt chunk check: `WebGLRenderer` still only in the lazy `ModelView`/`ModelViewer` chunks), `cargo test -p tabtivity -p app-serverd`, the daemon's `test-dlib`. No load flake this time.

### Flagged for user

- Parsing runs on the main thread of the one webview (a Worker would remove the
  remaining freeze risk for a legitimate 256 MiB binary file). The caps, the
  preflights and the reload backoff bound it; they do not remove it.
- A phone model whose `file.size` is under the cap but whose real size is over
  is fetched in full before `parseModel` refuses it (the cap is checked again
  with the real byte count).
- `OutboxViewer` keys the model's ready/failed state by `url`; a re-rendered
  `offline` object mints a new URL, so a failure card can flip back to the
  viewer for one remount (harmless: it fails the same way).
- A remote file over the phone's `viewLimits.show` shows the generic "no
  preview" text, not the model-specific size message.
- GLB: skinned meshes are baked at the rest pose; tangents and morph targets
  are dropped (normal maps use screen-space tangents). Untested on a real
  skinned file.
- STL smooth vs flat look identical on flat-faced parts; lighting, colours and
  grid are untuned (nothing was run live).
- The Reload notice's 1 s threshold and the 10x backoff are guesses.

## Step W — parse in a Worker (implementer)

Plan: "Step W" in `docs/model_viewer_plan.md` (W1–W10, after safety pass 1).
`parseModel(bytes, format, options)` keeps its API and now parses in a Worker.

### What was built

- `parse.ts` is the client. `ParseOptions` gains `signal` (abort terminates the
  Worker and rejects with an `AbortError`) and `transfer` (default false: the
  caller keeps its buffer). Byte cap on the main thread first; a pre-aborted
  signal makes no Worker; one `settled` flag; the 60 s timeout starts after the
  queue turn and covers the Worker and the texture decode; every exit calls
  `terminate()`. A crash, a failed script load, a `messageerror`, a throwing
  constructor and a malformed reply are `parse_failed` and never a retry on the
  main thread. At most one parse at a time on both hosts
  (`PARSE_SLOTS`, see safety pass 2), behind an abort-aware queue.
- No `Worker` (jsdom, an old webview): the same pipeline runs on the calling
  thread (`parseHandler` imported lazily → handler → reply check → rebuild), so
  every existing test and the hostile corpus exercise the real wire path.
- `parseWorker.ts` (glue) → `parseHandler.ts` (`handleParse`, a plain function,
  never throws) → `loaders.ts` (the old `parse.ts`: preflight, stock loaders,
  normals, GLB flattening, `finish` re-count). `workerLockdown.ts` is imported
  first and removes `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`,
  `indexedDB`, `caches`, `BroadcastChannel`, `Worker`, `SharedWorker`,
  `importScripts` and `navigator.sendBeacon`, only inside a dedicated worker.
  `BlobGate` stays as a second layer.
- `serialize.ts` turns the scene into plain data; `wire.ts` holds the shapes and
  `readReply`, the main thread's check; `rebuild.ts` builds the scene and
  decodes textures; `scene.ts` holds `ParsedModel` and the shared helpers
  (`neutralMaterial`, `countGeometry`, `disposeObject`, `BlobGate`,
  `BlobTextureLoader`). `index.ts` no longer exports `createGltfLoader` (it
  would pull the loaders into the viewer chunk).
- Hosts: both pass `signal`; the desktop passes `transfer: true` on the load and
  the reload path (the reload has its own controller, aborted on unmount and on
  a path change); the phone never transfers (it hands its buffer to `onBytes`).

### Message shape

Request: `{ kind: "parse", bytes: ArrayBuffer, format, host, maxTriangles }`.
Reply, one of:

- `{ kind: "error", code, detail?, triangles?, limit?, bytes?, byteLimit? }`
  (`code` one of `too_large | parse_failed | compressed_glb | empty`).
- `{ kind: "model", format, meshes, materials, textures, images }`:
  - mesh: `{ matrix[16], attributes[{name: position|normal|uv|color, array,
    itemSize, normalized}], index: Uint16Array|Uint32Array|null, material,
    instances: Float32Array(16 x n)|null }`. No names, groups, userData, lines
    or points. Position/normal/uv are Float32 (a quantized GLB's Int16 is
    denormalized in the Worker), colour Float32 or normalized Uint8/Uint16.
    Every array owns exactly its buffer (copied if it was a view, or aliased the
    input); every buffer is in the transfer list once.
  - material: `{ kind: neutral|standard|basic, color, emissive, ..., maps:
    { map|normalMap|roughnessMap|metalnessMap|aoMap|emissiveMap|alphaMap: textureIndex } }`
    (physical extensions are not carried).
  - texture: `{ image, channel, offset, repeat, center, rotation, matrix,
    matrixAutoUpdate, colorSpace, wrapS, wrapT, magFilter, minFilter,
    generateMipmaps }`; image: `{ bytes }` (encoded; the type is read from the
    magic bytes on the main thread, never from a field).

### How textures cross

The Worker never decodes: `createGltfLoader(gate, captured)` registers a plugin
that overrides the parser's `loadImageSource`, reads the image's bufferView
bytes, and returns an empty `Texture` tagged `userData.modelImage`. The stock
code around it still sets sampler, wrap, KHR_texture_transform and colour space.
The main thread re-sniffs each image's size, applies the host's pixel budget per
(image, sampler) upload, then decodes each image once through the existing
`BlobTextureLoader` (`<img>` under `img-src blob:`), revoking each blob URL as
soon as it loaded or failed. A failed decode is `parse_failed`.

### New caps

Unique uploaded textures 256 (desktop) / 64 (phone) and 10 000 materials, in
`checkGlbBounds` and in `readReply`; meshes 10 000 (the OBJ preflight already
caps objects at 10 000); the main thread also bounds triangles (arrays and
instances), vertices per mesh, total distinct buffer bytes, colours and numbers.

### Tests

`shared/model3d/worker.test.ts` (handler for every format, textured GLB, every
error code, deep node chain, quantized positions; round trips through
`structuredClone` with the transfer list; 57 reply-check refusals incl. an own
`__proto__` slot; lockdown; fake `Worker` for abort, pre-abort, timeout,
timeout during decode, crash, `messageerror`, constructor throw, malformed
reply, late reply, `preventDefault`, buffer kept/detached, live workers 0 after
every path; the queue and aborted waiters; the no-Worker path), cap tests in
`hostile.test.ts`, host signal/transfer tests in `ModelView.test.tsx` and
`MobileModelViewer.test.tsx`, and a service-worker test that the worker URL is
cached like any `/assets/` chunk.

### Flagged for user

- W8: the phone's `sw.js` precache list holds only the entry script and
  stylesheet; the worker chunk (like the viewer chunk and three) is cached the
  first time it is fetched online. After an app update an offline reopen needs
  one online open first (same as the viewer chunk today).
- The Worker is a classic worker in builds (the phone targets safari14) and a
  module worker under the dev server (`import.meta.env.DEV`), because Vite's dev
  server serves worker files as ES modules. Verified in the build output (one
  worker file per bundle, the dev branch removed); the dev-server path was not
  run (no app or dev server was started).
- Several OBJ objects are now several meshes sharing one material as before;
  OBJ `l` lines and PLY points are no longer carried (meshes only), so an OBJ
  with only lines is "empty".
- Material extensions (clearcoat, transmission, ...) show as plain standard
  materials. A GLB with a texture that will not decode now fails whole.
- A Worker is a thread of the same web process: it bounds freezes, not an OS
  out-of-memory.

### Gates (step W)

`scripts/gates-job.sh start --base a04d2da5b` on the code tip (before this docs
line): brand PASS, whitespace PASS, lint-fe PASS, build PASS, vitest PASS (the
changed-files run); clippy and cargo tests skipped (no Rust change). Built
bundles: one `parseWorker-*.js` (288 kB, classic) and one `parseHandler-*.js`
(77 kB, the no-Worker fallback) per bundle; `WebGLRenderer` and the GLTF loader
are in no entry chunk (the former only in `ModelView-*`/`ModelViewer-*`, the
latter only in the worker and fallback chunks).

### Step W safety pass 2

Fixes after the safety evaluator's re-check of `899f053bb` (each with a test
that fails without it):

1. **Image bytes multiplied through a shared bufferView (must-fix).** The worker
   emits one wire image per distinct bufferView range (`loaders.ts`: the first
   glTF image over a range owns the bytes; textures point at it), so 64 images
   over one view are one decode. `readReply` sums `image.bytes.byteLength` per
   image (not deduped by buffer) against the host's `modelByteCap("glb")` and
   bounds each image to 4 x its sniffed pixels + 1 MiB.
2. **Texture cap counted the wrong thing.** `checkGlbBounds` and `readReply` cap
   distinct images (256 desktop / 64 phone); texture objects (one per transformed
   use) are capped at 16 384 and bounded by the per-(image, sampler) pixel
   budget as before.
3. **Unhandled post failure.** `serve()` (the glue, in `parseHandler.ts`) answers
   a reply that cannot be posted, or a rejecting handler, with a `parse_failed`
   error reply instead of waiting out the 60 s timeout.
4. **Lockdown.** `navigator.serviceWorker` is shadowed with `sendBeacon`.
5. **Non-finite transforms.** A non-finite world matrix, node transform part or
   instance matrix is `parse_failed` in the worker (no more `finiteOr` 0 that
   collapsed a mesh to a point).
6. **One parse at a time on the desktop too** (`PARSE_SLOTS` 1/1; plan W9
   updated).

Gates for pass 2 (`scripts/gates-job.sh start --base a04d2da5b`, on `c880a3aff`):
brand, whitespace, lint-fe, build and vitest PASS; Rust gates skipped (no Rust
change).
