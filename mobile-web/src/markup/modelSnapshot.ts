/**
 * Mark up on a 3D model (`docs/model_markup_plan.md`): the frozen view the
 * marks are drawn on. The model viewer owns the stage, `MarkupView` owns the
 * markup object, and neither can see the other's half: the viewer hands
 * `MarkupView` a `ModelShooter`, and `MarkupView` — who has read the object —
 * says which view and page size to shoot. Pure helpers; no three.
 */
import type { ModelViewState } from "../../../shared/model3d/view";
import { hasSent, isEmpty } from "./layer";
import type { DecodedMarkup } from "./wire";

/** One snapshot: the picture as an object URL (the shooter's caller revokes
 *  it), the view it shows and its size in pixels — the page's size. */
export type ModelShot = { url: string; view: ModelViewState; size: [number, number] };

/** Shoots the stage: `view` applied first when given (a markup's stored one),
 *  else the stage's current view; `size` is the page's pixel size when given
 *  (marks are on it), else the stage box's. `null` when the stage cannot
 *  (disposed, context lost, no PNG). */
export type ModelShooter = (view: ModelViewState | null, size: readonly [number, number] | null) => Promise<ModelShot | null>;

/** What a model's markup view is given: `shoot` is `null` while the stage is
 *  not up yet (the model is still loading). Its presence marks a model. */
export type ModelMarkup = { shoot: ModelShooter | null };

/** The first page's size, marks on it unsent or sent. */
function markedSize(layer: DecodedMarkup["layer"]): [number, number] | null {
  const page = layer.pages[1] ?? layer.sent?.pages[1];
  return page ? [page.size[0], page.size[1]] : null;
}

/**
 * What to shoot for the object as it stands (`null`: none yet). While it holds
 * any mark (unsent or sent) or a round is out, its stored view is locked: the
 * snapshot is that view at the stored page size. With no object, no marks or
 * no stored view, `view` and `size` are `null`: the stage's current view, at
 * the stage box's size.
 */
export function shotAsk(state: Pick<DecodedMarkup, "view" | "layer" | "rounds"> | null): { view: ModelViewState | null; size: [number, number] | null } {
  if (!state?.view) return { view: null, size: null };
  const locked = !isEmpty(state.layer) || hasSent(state.layer) || state.rounds.some((round) => round.state === "out");
  if (!locked) return { view: null, size: null };
  return { view: state.view, size: markedSize(state.layer) };
}
