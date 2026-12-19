import { create } from "zustand";
import { useProjectsStore } from "./projects";
import { useBoxesStore } from "./boxes";
import { stripProjects, useBoxSliceStore } from "./boxSlice";
import { useTabsStore } from "./tabs";
import { barHiddenIdsNow } from "../lib/projects/barHidden";

/**
 * Where in the window steering is pointing. The mode is a small hierarchy the
 * arrows walk: ↓ goes one level in, ↑ one level out. It opens on the tabs of
 * the current project — switching tabs is what it is mostly for.
 *
 *   projects — ←/→ switch the project (the station ring), ↓ into its windows
 *   panes    — ←/→ step the subwindows (the tabs, when there is only one)
 *   tabs     — ←/→ step the focused subwindow's tabs
 *   scroll   — inside the active tab's terminal: ←/→ scroll it back and
 *              forth (`lib/terminal/terminalScroll`), ↓ back to its live end;
 *              or inside its document, the same (`lib/shortcuts/documentScroll`),
 *              ↓ to its end
 *   region   — a keyboard cursor walking the controls of one surface that
 *              has no tab bar: the side panel, the mail / calendar / to-do
 *              overlays, a pane's + menu, the settings dialog, the top bar
 *              (↑ from the projects), the root window's chrome (↑ from
 *              Root's tabs), or whatever dialog or menu is on top
 *              (`SteeringRegion`)
 */
export type SteeringLevel = "projects" | "panes" | "tabs" | "scroll" | "region";

/** The surfaces the region cursor can walk (see `lib/shortcuts/steeringRegion`). */
export type SteeringRegion =
  | "cockpit"
  | "side"
  | "mail"
  | "calendar"
  | "todo"
  | "addTab"
  | "settings"
  | "header"
  /** The root window's own chrome (Root view: the view tabs, the rail toggle,
   *  the bar's buttons), above the Root tabs. */
  | "chrome"
  /** The card over the active tab's terminal (Undo clear, a sign-in link, a
   *  CLI update notice). */
  | "card"
  /** The active agent tab's Subagents list (the Chat's top bar) and, with a
   *  subagent open, its bar (back, previous / next). */
  | "subagents"
  /** The dialog, right-click menu or top-bar menu on top of everything
   *  (`steeringRegion.topLayer`) — any of them, walked the same way. */
  | "overlay";

/** Every level but the region — where a region returns to. */
export type SteeringBaseLevel = Exclude<SteeringLevel, "region">;

/** A text box steering lent the keyboard to and takes it back from: the
 *  project jump (`/` on the tab-bar levels), the prompt box (I, and the Plan /
 *  Goal keys), a surface's own search field (`/` in a region), a dialog's text
 *  field (one it focused itself — a New Folder name — or Enter on one). */
export type SteeringHandoff = "jump" | "prompt" | "search" | "field";

/**
 * Transient state for keyboard steering mode (the `steeringMode` chord).
 *
 * `subwindowNav`'s sibling: kept out of the tabs store so entering/leaving the
 * mode never churns the layout tree, and deliberately not persisted — a
 * relaunch never starts steering, and every entry shows the keys (`legendHidden`
 * is per visit). While `active`, `useKeyboard` swallows every
 * key in a capture-phase listener (nothing may leak to the terminal
 * underneath), `FocusFrameOverlay` shows the subwindow badges, the project
 * pills wear their station numbers on the projects level, and the bottom legend
 * renders the current level's keys from `STEERING_KEYS`.
 *
 * `useKeyboard` mutates this imperatively via `getState()`; the overlays
 * subscribe reactively.
 */
interface KeyboardSteeringState {
  /** Steering on → keys captured, badges/legend visible. */
  visit: number;
  active: boolean;
  level: SteeringLevel;
  /** The surface the region cursor walks; set only while `level` is "region". */
  region: SteeringRegion | null;
  /** The level Escape returns to from a region. */
  regionReturn: SteeringBaseLevel;
  /** The regions under this one, innermost last: a dialog opened from the
   *  settings, a menu dropped from the top bar. Leaving a region comes back
   *  to the nearest one still on screen before the base level. */
  regionStack: SteeringRegion[];
  /** Enter the mode on the current project's tabs, then go to `level` when
   *  that is another (the level a box over steering came from). */
  enter: (level?: SteeringBaseLevel) => void;
  exit: () => void;
  setLevel: (level: SteeringBaseLevel) => void;
  enterRegion: (region: SteeringRegion) => void;
  /** Leave the region for the nearest one under it that `alive` says is
   *  still there (any, when omitted), else for the level it was entered from.
   *  Returns the region it came back to, or null for the base level. */
  leaveRegion: (alive?: (region: SteeringRegion) => boolean) => SteeringRegion | null;
  /** The key list folded into the corner badge (steering's H). For this visit
   *  only: every entry starts with the keys shown. */
  legendHidden: boolean;
  toggleLegend: () => void;
  /** The box that has the keyboard while steering waits to come back — the
   *  mode is off (keys reach the box) but the legend still says how to return.
   *  Null otherwise; entering or leaving the mode clears it. */
  handedTo: SteeringHandoff | null;
  /** Where `resume` comes back to. */
  handoffReturn: {
    level: SteeringLevel;
    region: SteeringRegion | null;
    regionReturn: SteeringBaseLevel;
    regionStack: SteeringRegion[];
  };
  /** Lend the keyboard to `box`: the mode goes off, remembering where it was. */
  handOff: (box: SteeringHandoff) => void;
  /** Steering back on where `handOff` left it. */
  resume: () => void;
  /** The box went away without coming back (a click elsewhere, a pick that
   *  moved focus on): nothing is waiting any more. */
  dropHandoff: () => void;
  /** Where the Back key returns to: the tab a status jump (Q R X) left, and
   *  the tab it landed on, so a run of jumps keeps the first tab
   *  (`lib/shortcuts/statusJump` `afterStatusJump`). Kept across leaving the
   *  mode; null when nothing was jumped from. */
  jumpBack: SteeringJumpBack | null;
  setJumpBack: (jumpBack: SteeringJumpBack | null) => void;
}

/** One tab in one scope, as the status jumps name it. */
export interface SteeringTabRef {
  scope: string;
  key: string;
}

export interface SteeringJumpBack {
  origin: SteeringTabRef;
  landed: SteeringTabRef;
}

export const useKeyboardSteeringStore = create<KeyboardSteeringState>((set, get) => ({
  visit: 0,
  active: false,
  level: "tabs",
  region: null,
  regionReturn: "tabs",
  regionStack: [],
  enter: (level = "tabs") => {
    set({ visit: get().visit + 1, active: true, level: "tabs", region: null, regionStack: [], handedTo: null, legendHidden: false });
    if (level !== "tabs") get().setLevel(level);
  },
  exit: () => set({ active: false, level: "tabs", region: null, regionStack: [], handedTo: null }),
  setLevel: (level) => set({ level, region: null, regionStack: [] }),
  enterRegion: (region) => {
    const { level, region: from, regionReturn, regionStack } = get();
    if (level !== "region" || !from) {
      set({ level: "region", region, regionReturn: level === "region" ? regionReturn : level, regionStack: [] });
      return;
    }
    // A surface over a surface (a dialog raised from settings, a menu off the
    // top bar) stacks: leaving it comes back to the one under it. The base
    // level stays the one the first was entered from.
    set({
      level: "region",
      region,
      regionReturn,
      regionStack: from === region ? regionStack : [...regionStack, from],
    });
  },
  leaveRegion: (alive) => {
    const stack = [...get().regionStack];
    while (stack.length > 0) {
      const under = stack.pop()!;
      if (!alive || alive(under)) {
        set({ region: under, regionStack: stack });
        return under;
      }
    }
    set({ level: get().regionReturn, region: null, regionStack: [] });
    return null;
  },
  legendHidden: false,
  toggleLegend: () => set({ legendHidden: !get().legendHidden }),
  handedTo: null,
  handoffReturn: { level: "tabs", region: null, regionReturn: "tabs", regionStack: [] },
  handOff: (box) => {
    const { level, region, regionReturn, regionStack } = get();
    set({ active: false, handedTo: box, handoffReturn: { level, region, regionReturn, regionStack } });
  },
  resume: () => set({ active: true, handedTo: null, ...get().handoffReturn }),
  dropHandoff: () => set({ handedTo: null }),
  jumpBack: null,
  setJumpBack: (jumpBack) => set({ jumpBack }),
}));

/**
 * The project "station" ring — the ONE list behind cycleProject / cycleProjectBack,
 * the steering digits (1 = station index 0), and the pill badges, so the three
 * can never number the strip differently.
 *
 * The **root terminal (`null`) leads the ring**: it is the pill strip's first
 * pill, so a shortcut that walks the strip has to stop there too (see the
 * history note on `useKeyboard`'s cycleProject). The rest are the non-inactive
 * projects in pill display order (`position`).
 *
 * **A box slice narrows the ring to the pills it shows** (`stripProjects`):
 * the box's members, inactive ones included (they have a pill in the slice),
 * plus the project in scope. Walking a slice never lands on a project whose
 * pill is hidden, and the badges count the same list. A tag filter narrows it
 * the same way (`stripProjects`' `tag`).
 */
export function projectStations(): (string | null)[] {
  const sliceId = useBoxSliceStore.getState().sliceBoxId;
  const box = sliceId ? useBoxesStore.getState().boxes.find((b) => b.id === sliceId) ?? null : null;
  const scope = useTabsStore.getState().scope;
  const { projects, activeId } = useProjectsStore.getState();
  const tag = useBoxSliceStore.getState().sliceTag;
  const strip = stripProjects(projects, box, scope, tag);
  // A slice or a tag filter ignores the hidden lists and hide mode (looking
  // into a box or a tag is where its hidden projects are found); only the
  // plain strip drops them — in hide mode all but the project in scope, so the
  // ring is root + that one.
  const hidden = box || tag ? new Set<string>() : barHiddenIdsNow(strip.map((p) => p.id));
  return [null, ...strip.filter((p) => !hidden.has(p.id) || p.id === scope || p.id === activeId).map((p) => p.id)];
}

let pendingSliceLeave: (() => void) | null = null;

/**
 * Steering's jumps that can land outside the box slice the strip shows — the
 * project jump, a status jump, Back — leave the box when they land on a
 * project that is not one of its members. Without this the slice stayed and
 * the project showed up as a guest pill in the box's tinted strip, as if it
 * were inside the box. The ←/→ ring and the digits never leave a slice: they
 * walk its own pills.
 *
 * Call it before the switch is asked for. The slice is cleared the moment the
 * tabs store reaches the project (synchronously with the scope change, so the
 * guest pill is never painted, and after it, so leaving the slice stops the
 * box-reopened members the way leaving a box does — the one on screen is no
 * longer a member). A jump that never lands, or a newer one, drops the wait.
 */
export function leaveSliceOnLanding(projectId: string): void {
  pendingSliceLeave?.();
  pendingSliceLeave = null;
  const sliceId = useBoxSliceStore.getState().sliceBoxId;
  // The root, Tabby and a box's own scope are no project: they leave the
  // slice alone (a box scope selects its own slice, `followScope`).
  if (!sliceId || !useProjectsStore.getState().projects.some((p) => p.id === projectId)) return;
  const box = useBoxesStore.getState().boxes.find((b) => b.id === sliceId);
  if (box?.member_ids.includes(projectId)) return;
  const leave = () => {
    if (useBoxSliceStore.getState().sliceBoxId === sliceId) useBoxSliceStore.getState().setSlice(null);
  };
  if (useTabsStore.getState().scope === projectId) {
    leave();
    return;
  }
  const stopTabs = useTabsStore.subscribe((state, prev) => {
    if (state.scope === prev.scope) return;
    cancel();
    if (state.scope === projectId) leave();
  });
  // Another box picked meanwhile: that is where the user went.
  const stopSlice = useBoxSliceStore.subscribe((state) => {
    if (state.sliceBoxId !== sliceId) cancel();
  });
  const timer = setTimeout(() => cancel(), 30_000);
  const cancel = () => {
    stopTabs();
    stopSlice();
    clearTimeout(timer);
    if (pendingSliceLeave === cancel) pendingSliceLeave = null;
  };
  pendingSliceLeave = cancel;
}
