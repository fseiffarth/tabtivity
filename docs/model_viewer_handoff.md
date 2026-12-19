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
_pending_

## Step C — phone
_pending_

## Review
_pending_

## Flagged for user
