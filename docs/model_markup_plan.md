# Mark up on 3D models — plan

Mark up (the PDF/picture markup, `docs/markup_objects_plan.md`) on the 3D
model viewer (`.stl .obj .ply .glb`, `docs/model_viewer_plan.md`), desktop
`src/components/embed/ModelView.tsx` and phone
`mobile-web/src/components/ModelViewer.tsx`.

## Fixed decisions (the user's, 2026-12-19)

1. **Frozen view.** Mark up freezes the current camera view as a picture.
   You mark it with the whole picture toolset, and Submit sends the picture
   with the marks drawn on, the marks, the model file's path and the camera.
   One view per markup, so one page (`n` 1) in snapshot pixels.
2. **Desktop + phone** in one change.

## Rules derived from them

- The markup object of a model has `kind: "model"` and a `view`
  (`ModelViewState`, `shared/model3d/view.ts`). The view is what the marks
  were drawn on. While the object holds any mark (unsent or sent) or a round
  is out, its view is **locked**: entering Mark up restores it (camera, up
  axis, render mode, cut) and snapshots at the stored page size. Orbiting is
  off while marking. With no object, or an object with no marks, entering
  takes the current view, and the first save writes it.
- The snapshot is re-rendered on each device from the view at the page's
  size (`snapshotSize`; the page size *is* the snapshot's pixel size). It is
  never stored. Theme colours may differ between devices. That is accepted.
- A model file that changed on disk while marking: same door as a picture
  (`diskChanged` / `diskChangeAction`). A reload under the marks re-renders
  the snapshot from the stored view.
- Submit for a model = the picture Submit. `pages: [{n:1,…, layerPng}]`, plus
  `picture_png` = the snapshot with the marks drawn on (`composedPng`).
  The backend accepts a model source by its extension (`MODEL_EXTENSIONS`,
  case-insensitive) when a picture is given. It never reads the model's
  bytes for it: only existence and the extension, so a model over
  `MAX_OUTBOX_FILE` still works. No `apply`-round undo snapshot (as a
  picture). The prompt says it is a rendered view of the 3D model `<rel>`,
  names the camera position/target, up axis, mode and cut in plain words,
  and that the marked picture shows the marks on that view.

## Interfaces (every part codes against these)

### `shared/model3d/view.ts` (written)
`ModelViewState`, `parseModelView`, `sameModelView`, `snapshotSize`,
`SNAPSHOT_MAX_SIDE` (2048), `SNAPSHOT_MIN_SIDE`. Re-exported from
`shared/model3d/index.ts` (part A).

### `ModelStage` additions (part A, `shared/model3d/stage.ts`)
- `view(): ModelViewState`: the current camera, controls target, up axis,
  mode and cut.
- `setView(view: ModelViewState): void`: applies the up axis (no refit),
  mode, cut, then camera position and controls target. Clip range kept
  sane for the model radius. Redraws.
- `setInteractive(on: boolean): void`: orbit controls and measure picks
  on/off (off while marking).
- `snapshot(width: number, height: number): HTMLCanvasElement | null`
  renders one frame at exactly `width`×`height` pixels (pixel ratio 1,
  camera aspect = w/h). It copies the frame synchronously into a new 2D canvas
  of that size, then restores the renderer's size, ratio and aspect and redraws.
  Measure visuals are hidden for it. `null` when disposed, the context is lost
  or there is no model. Works while the pane is hidden. Hosts turn the canvas
  into a PNG blob (`canvas.toBlob`) and an object URL for an `<img>`.

### Markup core, both hosts (part A, `mobile-web/src/markup/`)
- `object.ts`: kind is `MarkupKind = "pdf" | "image" | "model"` everywhere
  it was `"pdf" | "image"` (object, change, summary). `MarkupObject.view?:
  ModelViewState | null`. `MarkupChange.view?: ModelViewState`.
- `wire.ts` `decodeObject`: keeps `kind: "model"`, `view` through
  `parseModelView` (bad → `null`).
- `sync.ts`: `MarkupDraft.view?: ModelViewState | null`. A write carries
  `change.view` when the draft has a view and the server object has none
  or a different one (`sameModelView`). The optimistic object keeps it.
  Hosts send a view only when the object is new or holds no marks.

### Backend (part A, Rust)
- `services::markups`: `Kind::Model` (`"model"`), `FileRef::kind()` by
  model extension. `MarkupObject.view: Option<ModelView>` (serde default,
  skipped when none), `MarkupChange.view: Option<ModelView>`, validated as
  `parseModelView` does (finite, |coord| ≤ 1e9, position ≠ target, enums,
  cut.at in 0..=1). Accepted only on a `Model` object (else `invalid`). A
  view change on an object that holds marks or a round out is a `conflict`.
  `summary` carries the kind.
- `services::mobile_control::markup`: desktop `submit_local_with_undo` and
  the phone's submit route accept a model source as described above.
  `Prompt` gains the model view for its wording. `markup_read` (MCP) treats a
  model like a picture plus the view line.
- Tests for each: a model object round-trips with its view. A view on a
  non-model object is refused, and a view change with marks is a conflict.
  A model submit's prompt names the view and works for a model over 24 MiB.
  A model without a picture is refused.

### Desktop host (part B)
`ModelView.tsx` hosts Mark up as `ImageView` does: `useMarkupHost` with a
new `kind: "model"` (picture-like: `isPicture` true, `change.kind
"model"`, plus `view` for the first save). It takes the pending
"enter Mark up" (`openMarkup`) like the others. While marking, the canvas
stays mounted but hidden under the snapshot `<img>`, fitted to the body.
The `PdfMarkupLayer`, ticks, dock, panel, list and bar are as in
`ImageView`. Escape and keys are the same. `UntestedTag id="desktop.markup.model"`
and a row in `src/lib/untested.ts`. i18n via `useT`. A `docs/help/` paragraph
goes where the viewer's help is. Filemap rows are updated.

### Phone host (part C)
`ModelViewer.tsx` gets **Mark up** where `OutboxViewer` offers it for a
picture (same conditions: `markup`/`newTab`/offline). It snapshots
(`stage.snapshot`) from the stored view or the current one, then opens
`MarkupView` on that snapshot. `MarkupView` gets an optional
`snapshot: { url: string; view: ModelViewState }`. With it, the picture `<img>`
shows `snapshot.url`, kind is `"model"`, and the first save carries the view.
The phone's markup navigation (`markup/openTarget.ts`, `MarkupsSheet`,
`markupRows`) opens a model markup in `ModelViewer` straight into marking.
`npm run mobile:bundle` after.

## Ownership (no two parts edit one file)
- A: `src-tauri/**`, `shared/model3d/**` (except `view.ts`, done),
  `mobile-web/src/markup/{object,wire,sync}.ts` and their tests.
- B: `src/**` (desktop), `docs/help/`, `docs/filemap_frontend.md` desktop rows.
- C: `mobile-web/src/**` except A's three files. Phone i18n and phone tests in
  `src/__tests__/mobile/`.
- Strings: both hosts share `src/lib/i18n/*.ts`. B adds its keys right after
  the `modelView.*` block in `en.ts`. C adds its keys (`mobile.markup.model*`
  or `modelView.markup*` phone keys) after the `mobile.markup.*` block. Each
  re-reads before each edit, because two agents edit that file. Other
  languages: as the file's own convention says (English holds every key).
- I (the coordinator) run the gates and review once all three report.
