// The feature-hint catalogue (`lib/shortcuts/featureHints.ts`): ~100 tips, each
// pointing at a control by CSS selector. A selector rots silently when chrome is
// renamed (the hint just never shows), so this gate checks every class and
// `data-hint-anchor` the catalogue names still exists in the source.
import { describe, expect, it } from "vitest";
// @ts-expect-error node:fs has no type declarations in this project (no @types/node)
import { readdirSync, readFileSync } from "node:fs";
import { enSource, translate } from "../../lib/i18n";
import { FEATURE_HINTS, type FeatureHintSpec } from "../../lib/shortcuts/featureHints";
import { HINTS, pickHint, resolveHintBody, type HintCtx } from "../../lib/shortcuts/hints";
import { UNBOUND } from "../../lib/shortcuts/shortcuts";
import { useSettingsStore } from "../../stores/settings";

// vitest runs from the repo root (the untested-register gate relies on that too).
const SRC = "src";

type Entry = { name: string; isDirectory: () => boolean };

function sourceText(): string {
  const parts: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true }) as Entry[]) {
      if (entry.name === "__tests__" || entry.name === "i18n") continue;
      const full = `${dir}/${entry.name}`;
      if (entry.isDirectory()) walk(full);
      else if (/\.(tsx?|css)$/.test(entry.name)) parts.push(readFileSync(full, "utf8") as string);
    }
  };
  walk(SRC);
  return parts.join("\n");
}

const active: HintCtx = { projectCount: 1, activeId: "p1" };
const dict = enSource as Record<string, string>;

describe("the feature-hint catalogue", () => {
  it("has about a hundred hints with unique ids", () => {
    const ids = FEATURE_HINTS.map((h) => h.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBeGreaterThanOrEqual(90);
    expect(new Set(HINTS.map((h) => h.id)).size).toBe(HINTS.length);
  });

  it("has English copy for every hint, using only known placeholders", () => {
    for (const def of HINTS.filter((hint) => hint.tier === "feature")) {
      const { id } = def;
      for (const part of ["title", "body"]) {
        const text = dict[`hint.f.${id}.${part}`];
        expect(text, `hint.f.${id}.${part} is missing from en.ts`).toBeTruthy();
        const rendered = part === "body"
          ? resolveHintBody(def, (key, params) => translate("en", key, params))
          : translate("en", def.titleKey);
        expect(rendered, `${id} ${part} has an unresolved placeholder`).not.toMatch(/\{[^}]*\}/);
      }
      expect(dict[`hint.f.${id}.body`].length, `${id} body is too long for a bubble`).toBeLessThanOrEqual(260);
    }
  });

  it("shows how to enter navigation with a rebound or unassigned shortcut", () => {
    const def = HINTS.find((hint) => hint.id === "steering-stations")!;
    const { settings } = useSettingsStore.getState();
    const body = () => resolveHintBody(def, (key, params) => translate("en", key, params));
    try {
      useSettingsStore.setState({
        settings: { ...settings, keyboard_shortcuts: { steeringMode: { key: "F8" } } },
      });
      expect(body()).toContain("Press F8 to enter navigation mode");
      useSettingsStore.setState({
        settings: { ...settings, keyboard_shortcuts: { steeringMode: UNBOUND } },
      });
      expect(body()).toContain("in Keyboard Shortcuts");
      expect(body()).not.toMatch(/\{[^}]*\}/);
    } finally {
      useSettingsStore.setState({ settings });
    }
  });

  it("names every live shortcut it mentions, or where to assign one", () => {
    const { settings } = useSettingsStore.getState();
    const cases = [
      { id: "steering-enter", action: "steeringMode" },
      { id: "header-settings", action: "shortcutHelp" },
      { id: "tab-search", action: "searchTabs" },
    ];
    try {
      for (const { id, action } of cases) {
        const def = HINTS.find((hint) => hint.id === id)!;
        const body = () => resolveHintBody(def, (key, params) => translate("en", key, params));
        useSettingsStore.setState({ settings: { ...settings, keyboard_shortcuts: { [action]: { key: "F8" } } } });
        expect(body(), id).toContain("F8");
        useSettingsStore.setState({ settings: { ...settings, keyboard_shortcuts: { [action]: UNBOUND } } });
        expect(body(), id).toContain("in Keyboard Shortcuts");
        expect(body(), id).not.toMatch(/\{[^}]*\}/);
      }
    } finally {
      useSettingsStore.setState({ settings });
    }
  });

  it("points only at classes and anchors that still exist in the source", () => {
    const text = sourceText();
    for (const { id, anchor } of FEATURE_HINTS) {
      for (const [, cls] of anchor.matchAll(/\.([A-Za-z0-9_-]+)/g)) {
        expect(text.includes(cls), `${id}: no component or stylesheet mentions .${cls}`).toBe(true);
      }
      for (const [, value] of anchor.matchAll(/data-hint-anchor="([^"]+)"/g)) {
        expect(text.includes(`data-hint-anchor="${value}"`), `${id}: nothing carries data-hint-anchor="${value}"`).toBe(true);
      }
    }
  });
});

describe("pickHint with feature hints", () => {
  const seenCore = new Set(["add-tab", "toggle-panels", "file-tree", "create-project"]);

  it("never offers a feature hint without a way to look at the screen", () => {
    expect(pickHint(active, seenCore, true)).toBeNull();
  });

  it("offers one only while its anchor is on screen", () => {
    const onScreen = (sel: string) => sel === ".cal-sidebar";
    expect(pickHint(active, seenCore, true, { anchorOnScreen: onScreen })).toBe("cal-caldav");
    expect(pickHint(active, seenCore, true, { anchorOnScreen: () => false })).toBeNull();
  });

  it("holds feature hints back when the session cap or gap says so", () => {
    expect(pickHint(active, seenCore, true, { anchorOnScreen: () => true, allowFeature: false })).toBeNull();
  });

  it("ranks what is open now above always-on chrome", () => {
    const picked = pickHint(active, seenCore, true, { anchorOnScreen: () => true });
    const spec = (FEATURE_HINTS as readonly FeatureHintSpec[]).find((h) => h.id === picked);
    expect(spec).toBeDefined();
    expect(spec?.ambient).toBeFalsy();
  });

  it("offers the other-runtimes hint only with that experiment on", () => {
    const before = useSettingsStore.getState();
    const hint = HINTS.find((h) => h.id === "header-models-runtimes")!;
    useSettingsStore.setState({ settings: {} });
    expect(hint.when(active)).toBe(false);
    useSettingsStore.setState({ settings: { other_runtimes: true } });
    expect(hint.when(active)).toBe(true);
    useSettingsStore.setState(before, true);
  });

  it("skips seen hints and falls through the catalogue", () => {
    const before = useSettingsStore.getState();
    useSettingsStore.setState({ settings: { other_runtimes: true } });
    // Four projects and no box: the one situational hint (box-create) is eligible too.
    const ctx: HintCtx = { ...active, projectCount: 4, boxCount: 0 };
    const seen = new Set(seenCore);
    const order: string[] = [];
    for (let i = 0; i < FEATURE_HINTS.length; i++) {
      const next = pickHint(ctx, seen, true, { anchorOnScreen: () => true });
      if (!next) break;
      order.push(next);
      seen.add(next);
    }
    expect(order.length).toBe(FEATURE_HINTS.length);
    expect(pickHint(ctx, seen, true, { anchorOnScreen: () => true })).toBeNull();
    useSettingsStore.setState(before, true);
  });

  describe("the box-create hint (a ghost pill, four projects, no box)", () => {
    const onlyGhost = (sel: string) => sel === ".box-ghost-pill";
    const pick = (ctx: HintCtx, anchorOnScreen: (sel: string) => boolean = onlyGhost) =>
      pickHint(ctx, seenCore, true, { anchorOnScreen });

    it("shows with four projects and no box while the ghost pill is on screen", () => {
      expect(pick({ ...active, projectCount: 4, boxCount: 0 })).toBe("box-create");
      expect(pick({ ...active, projectCount: 9, boxCount: 0 })).toBe("box-create");
    });

    it("waits for four projects", () => {
      expect(pick({ ...active, projectCount: 3, boxCount: 0 })).toBeNull();
    });

    it("never shows once a box exists, or while the box count is unknown", () => {
      expect(pick({ ...active, projectCount: 6, boxCount: 1 })).toBeNull();
      expect(pick({ ...active, projectCount: 6 })).toBeNull();
    });

    it("needs its anchor on screen like every feature hint", () => {
      expect(pick({ ...active, projectCount: 6, boxCount: 0 }, () => false)).toBeNull();
    });

    it("has copy in all five languages", () => {
      for (const lang of ["en", "de", "es", "fr", "it"] as const) {
        for (const part of ["title", "body"]) {
          expect(translate(lang, `hint.f.box-create.${part}` as never).length).toBeGreaterThan(0);
        }
      }
    });
  });

  it("still lets an anchored onboarding hint wait for its anchor", () => {
    expect(pickHint(active, new Set(), true, { anchorOnScreen: () => false })).toBe("toggle-panels");
  });
});
