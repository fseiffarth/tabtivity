import { IS_MAC } from "../platform";
import { livePanelToggleLabel, liveShortcutChord, liveShortcutLabel } from "./shortcutHint";
import { chordLabel, isUnbound, type ShortcutAction } from "./shortcuts";
import type { TranslationKey } from "../i18n";
import { FEATURE_HINTS, featureBodyKey, featureTitleKey, type FeatureHintId, type FeatureHintSpec } from "./featureHints";

/** How to enter "focus mode" (panels hidden), translated. The key named is the
 *  one the user has, read live from `livePanelToggleLabel` — the same answer
 *  the key handler and the shortcut sheet use. Its default: a lone Super on a
 *  Linux desktop that leaves that key to the focused window (Cinnamon, XFCE),
 *  F9 where the shell claims it (GNOME, KDE) and on Windows (the Win key is
 *  OS-reserved). There used to be a constant here saying "Super" for every
 *  Linux desktop, which told a GNOME user to press the key that opens the
 *  overview. On macOS the Meta key is reserved for Cmd shortcuts, so the
 *  lone-key toggle is disabled (see useKeyboard) — there the panels stay
 *  reachable via the cursor-to-edge reveal. F11 always toggles fullscreen.
 *  Takes `t` as a parameter since this is a pure (store-free) helper. */
export function focusModeTip(t: (key: TranslationKey, params?: Record<string, string | number>) => string): string {
  return IS_MAC
    ? t("onboarding.focusModeTipMac")
    : t("onboarding.focusModeTipOther", { key: livePanelToggleLabel() });
}

/** One numbered step in the first-run "How to start" instruction. The same copy
 *  feeds the dialog and the Feature Guide so onboarding stays in lockstep. */
export interface HowToStep {
  titleKey: TranslationKey;
  bodyKey: TranslationKey;
}

export const HOW_TO_START_STEPS: HowToStep[] = [
  { titleKey: "howToStart.step2Title", bodyKey: "howToStart.step2Body" },
  { titleKey: "howToStart.step1Title", bodyKey: "howToStart.step1Body" },
  { titleKey: "howToStart.step3Title", bodyKey: "howToStart.step3Body" },
  { titleKey: "howToStart.step4Title", bodyKey: "howToStart.step4Body" },
];

/** Stable id for a contextual hint. Persisted in `settings.hints_seen` and
 *  `settings.hints_read`, so renaming one resets it for everyone — pick carefully. */
export type HintId =
  | "create-project"
  | "add-tab"
  | "toggle-panels"
  | "file-tree"
  | "codex-hook-trust"
  | FeatureHintId;

/** Stable id for a hint's optional one-click action. An id rather than a callback
 *  so this module stays pure and store-free (and `HINTS` stays a plain constant);
 *  `HintHost` maps it to the handler. */
export type HintActionId = "codex-hooks";

/** A snapshot of the bits of app state the hint predicates care about, assembled
 *  by HintHost from the projects/tabs stores. Kept tiny and serializable-ish so
 *  predicates stay pure and testable. */
export interface HintCtx {
  /** Number of active project pills. */
  projectCount: number;
  /** Number of boxes. Optional: absent means "not known", which never makes a
   *  box-dependent hint eligible. */
  boxCount?: number;
  /** The current project scope, or null at root / no active project. */
  activeId: string | null;
  /** A Codex tab is open and Codex is refusing to run Tabtivity's session hook, so
   *  resume is on the rollout-scanning fallback. Optional: absent means "not
   *  probed" (no Codex tab open), which is never eligible. */
  codexHookNeedsTrust?: boolean;
}

export interface HintDef {
  id: HintId;
  /** "feature" hints (the `FEATURE_HINTS` catalogue) are paced harder than the
   *  onboarding ones — a per-session cap and a long gap, see `HintHost` — and
   *  surface only while their anchor is on screen. Absent means onboarding. */
  tier?: "feature";
  /** Says something about the state right now rather than teaching a feature,
   *  so it keeps its rank and its pace however often it has come up. */
  situational?: boolean;
  /** Higher wins when several hints are eligible at once (shown one at a time)
   *  and came up equally long ago. */
  priority: number;
  /** `document.querySelector` selector for the element to point at, or null to
   *  render as a centered top banner (no anchor). */
  anchor: string | null;
  /** Which side of the anchor the bubble sits on. Ignored for banners. */
  placement: "top" | "bottom";
  titleKey: TranslationKey;
  /** Static body key, or null when the body is computed dynamically (see
   *  `resolveHintBody`) — only "toggle-panels" needs that, for its per-OS tip. */
  bodyKey: TranslationKey | null;
  /** An extra button that *does* the thing the hint is about, instead of only
   *  describing it. */
  action?: { labelKey: TranslationKey; id: HintActionId };
  /** Eligible to surface only while this returns true for the current context. */
  when: (ctx: HintCtx) => boolean;
}

/** Onboarding and situational hints first, then one per `FEATURE_HINTS` row in
 *  catalogue order (priority just under the onboarding ones, falling by row). */
const CORE_HINTS: HintDef[] = [
  {
    // Actionable and situational rather than onboarding filler, so it outranks
    // everything but the empty-workspace prompt.
    id: "codex-hook-trust",
    situational: true,
    priority: 90,
    anchor: null,
    placement: "top",
    titleKey: "hint.codexHookTitle",
    bodyKey: "hint.codexHookBody",
    action: { labelKey: "hint.codexHookAction", id: "codex-hooks" },
    when: (c) => c.codexHookNeedsTrust === true,
  },
  {
    id: "create-project",
    situational: true,
    priority: 100,
    anchor: '[data-hint-anchor="add-project"]',
    placement: "bottom",
    titleKey: "hint.createProjectTitle",
    bodyKey: "hint.createProjectBody",
    when: (c) => c.projectCount === 0,
  },
  {
    id: "add-tab",
    priority: 80,
    anchor: '[data-hint-anchor="tab-add"]',
    placement: "bottom",
    titleKey: "hint.addTabTitle",
    bodyKey: "hint.addTabBody",
    when: (c) => c.activeId !== null,
  },
  {
    id: "toggle-panels",
    priority: 60,
    anchor: null,
    placement: "top",
    titleKey: "hint.togglePanelsTitle",
    bodyKey: null,
    when: (c) => c.activeId !== null,
  },
  {
    id: "file-tree",
    priority: 50,
    anchor: null,
    placement: "top",
    titleKey: "hint.fileTreeTitle",
    bodyKey: "hint.fileTreeBody",
    when: (c) => c.activeId !== null,
  },
];

export const HINTS: HintDef[] = [
  ...CORE_HINTS,
  ...(FEATURE_HINTS as readonly FeatureHintSpec[]).map(
    (spec, i): HintDef => ({
      id: spec.id as FeatureHintId,
      tier: "feature",
      // Tips for what is open right now beat tips for chrome that is always there.
      priority: (spec.ambient ? 20 : 40) - i * 0.01,
      anchor: spec.anchor,
      placement: spec.placement ?? "bottom",
      titleKey: featureTitleKey(spec.id),
      bodyKey: featureBodyKey(spec.id),
      when: spec.when ?? (() => true),
    }),
  ),
];

/** Feature hints whose body names a rebindable shortcut, read live: `.body`
 *  with `{shortcut}` while it has a key, `.unbound` (naming the action and the
 *  Keyboard Shortcuts page) once the user cleared it. */
const SHORTCUT_BODIES: Partial<Record<HintId, ShortcutAction>> = {
  "steering-stations": "steeringMode",
  "steering-enter": "steeringMode",
  "header-settings": "shortcutHelp",
  "tab-search": "searchTabs",
};

/** Resolve the hint with the shortcuts currently assigned in settings. */
export function resolveHintBody(
  def: HintDef,
  t: (key: TranslationKey, params?: Record<string, string | number>) => string,
): string {
  if (def.id === "editor-autocomplete") {
    return t("hint.f.editor-autocomplete.body", { shortcut: liveShortcutLabel("editorAutocomplete") });
  }
  const action = SHORTCUT_BODIES[def.id];
  if (action) {
    const chord = liveShortcutChord(action);
    return isUnbound(chord)
      ? t(`hint.f.${def.id}.unbound` as TranslationKey, {
          action: t(`shortcut.${action}` as TranslationKey),
          settings: t("nav.shortcuts.title"),
        })
      : t(featureBodyKey(def.id), { shortcut: chordLabel(chord) });
  }
  return def.bodyKey ? t(def.bodyKey) : focusModeTip(t);
}

export interface PickOptions {
  /** Whether a selector's target is on screen right now. Anchored hints are
   *  eligible only while this says yes; feature hints also need it to be given
   *  at all (a caller that cannot look at the DOM never gets one). */
  anchorOnScreen?: (selector: string) => boolean;
  /** False holds every paced hint back (session cap / gap not yet over):
   *  see `isPacedHint`. */
  allowFeature?: boolean;
  /** When each hint last came up (ms epoch; `settings.hints_shown`). The hint
   *  that came up longest ago goes first, so closing one without reading it
   *  still lets the next have its turn. Absent means none has. */
  shownAt?: Readonly<Record<string, number>>;
  /** Whether a hint won its draw for this sitting (`stores/hints` `hintDrawn`:
   *  each Read halves the chance). Asked last, so only a hint that would
   *  otherwise show is drawn. Absent means every hint is drawn. */
  drawn?: (id: HintId) => boolean;
}

/** When `def` last came up, 0 when it never has or the hint is situational. */
function lastShown(def: HintDef, shownAt: PickOptions["shownAt"]): number {
  const at = shownAt?.[def.id];
  return !def.situational && typeof at === "number" ? at : 0;
}

/** Whether `def` is held to the sitting's cap and gap: every feature tip, and
 *  any other hint coming back for another turn. Without the second half the
 *  onboarding hints, which have no cap, would replay at every start. */
export function isPacedHint(def: HintDef, shownAt: PickOptions["shownAt"]): boolean {
  return def.tier === "feature" || lastShown(def, shownAt) > 0;
}

/** Pure selection: of the unseen hints eligible for this context, the one that
 *  came up longest ago, priority deciding among equals (so never-shown hints go
 *  first, by rank), or null. Returns null when hints are disabled. Exported for
 *  unit tests. */
export function pickHint(
  ctx: HintCtx,
  seen: ReadonlySet<string>,
  enabled: boolean,
  opts: PickOptions = {},
): HintId | null {
  if (!enabled) return null;
  const { anchorOnScreen, allowFeature = true, shownAt, drawn } = opts;
  const eligible = HINTS.filter((h) => !seen.has(h.id) && h.when(ctx)).sort(
    (a, b) => lastShown(a, shownAt) - lastShown(b, shownAt) || b.priority - a.priority,
  );
  for (const h of eligible) {
    if (!allowFeature && isPacedHint(h, shownAt)) continue;
    if (h.tier === "feature" && !anchorOnScreen) continue;
    if (h.anchor && anchorOnScreen && !anchorOnScreen(h.anchor)) continue;
    if (drawn && !drawn(h.id)) continue;
    return h.id;
  }
  return null;
}
