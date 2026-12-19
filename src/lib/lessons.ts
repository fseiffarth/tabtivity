import { ADVANCED_TOUR_STEPS, TOUR_STEPS, type TourStep } from "./tour";
import type { TranslationKey } from "./i18n";
import type { Settings } from "../types";
import { experimentalEnabled, type ExperimentalFlag } from "./experimental";
import { chordLabel, modifierLabel, projectCycleLabels, resolveChord, type ShortcutAction } from "./shortcuts/shortcuts";

/** A shortcut's default chord as prose names it ("Ctrl+Shift+A", "⇧⌘A"),
 *  for lesson copy that names one (`projectCycleLabels` does the same). */
const chord = (action: ShortcutAction) => chordLabel(resolveChord(action, undefined));

/**
 * Task "lessons" — short, replayable narrated walkthroughs for specific jobs
 * (add a project, install an agent, use a local model, …). Each lesson is a
 * step list run through the one tour engine (`TourHost` /
 * `useTourStore.startLesson`), so it reuses the spotlight, click-blocking, and
 * Back/Next navigation. Picked from the `LessonsMenu`.
 *
 * The two overview tours are lessons too — the quick tour opens Basics and the
 * tour of other machines opens Advanced — so there is one place to learn
 * Tabtivity instead of a tour, an advanced tour, and a lesson list side by side.
 * Only the quick tour counts as onboarding done (`completesOnboarding`).
 *
 * Most steps spotlight a persistent entry-point control (the + button, the gear,
 * the 🧠 menu) by a verified selector; menu/dialog internals — which only exist
 * while open and which the narrated, click-blocking overlay can't keep pinned —
 * are described as centered cards (`anchor: null`). Copy matches the terse,
 * friendly onboarding voice.
 *
 * Lessons are also interactive where there is something real to do: a step can
 * carry a `StepTask` naming the action ("open the add menu") and the signal
 * that proves it happened (the menu is on screen). While one is pending the
 * overlay stops swallowing clicks, so the user operates the real control; doing
 * it earns a `:)` and the lesson moves on by itself. The narrated steps in
 * between are unchanged, and Next still works everywhere — a task on a control
 * this machine doesn't have (an indicator that's switched off, a file type this
 * project doesn't contain) must never be able to wedge a lesson. Tasks sit on
 * the entry-point steps for that reason: those controls are always there.
 *
 * Order is meaningful: lessons run easiest → hardest and are grouped into tiers
 * (`LESSON_CATEGORIES`). `LESSONS` stays sorted so each category's lessons are
 * contiguous and the picker can render a header per tier just by walking the
 * array. Within a tier the lessons themselves also ramp from simplest to most
 * involved.
 */

/** Difficulty tiers, in the order the picker shows them (easy → hard). Stable
 *  ids, not display text — `categoryLabel` resolves the translated label. */
export const LESSON_CATEGORIES = ["basics", "agentsModels", "advanced"] as const;
export type LessonCategory = (typeof LESSON_CATEGORIES)[number];

/** Translated tier label, by category id. */
export const LESSON_CATEGORY_LABEL_KEYS: Record<LessonCategory, TranslationKey> = {
  basics: "lessons.categoryBasics",
  agentsModels: "lessons.categoryAgentsModels",
  advanced: "lessons.categoryAdvanced",
};

export function categoryLabel(
  category: LessonCategory,
  t: (key: TranslationKey, params?: Record<string, string | number>) => string,
): string {
  return t(LESSON_CATEGORY_LABEL_KEYS[category]);
}

export interface Lesson {
  /** Stable id (also the React key in the picker). */
  id: string;
  /** Difficulty tier; groups the lesson under a header in the picker. */
  category: LessonCategory;
  /** Menu label. */
  titleKey: TranslationKey;
  /** One-line description shown under the title in the picker. */
  blurbKey: TranslationKey;
  steps: TourStep[];
  /** Finishing (or skipping) it sets `tour_completed` and stops the hints it
   *  taught — the quick tour only; every other lesson is replayable as is. */
  completesOnboarding?: true;
  /** The experiment this lesson teaches: not offered while it is off (`lessonOffered`). */
  experiment?: ExperimentalFlag;
}

/** Whether `lesson` is offered under these settings. */
export function lessonOffered(lesson: Lesson, settings: Settings | null | undefined): boolean {
  return !lesson.experiment || experimentalEnabled(settings, lesson.experiment);
}

/** The quick tour's lesson id — what the wizard's "Take a tour" and the
 *  `tabtivity:start-tour` event start. */
export const TOUR_LESSON_ID = "tour";

/** Reveal the right-side file panel so a step's anchor exists to spotlight.
 *  AppShell listens for this (the panel is otherwise hover-revealed). */
const revealFilePanel = () => window.dispatchEvent(new Event("app:reveal-side-panel"));

export const LESSONS: Lesson[] = [
  // ── Basics ──────────────────────────────────────────────────────────────
  {
    id: TOUR_LESSON_ID,
    category: "basics",
    titleKey: "lessons.tour.title",
    blurbKey: "lessons.tour.blurb",
    steps: TOUR_STEPS,
    completesOnboarding: true,
  },
  {
    id: "add-project",
    category: "basics",
    titleKey: "lessons.addProject.title",
    blurbKey: "lessons.addProject.blurb",
    steps: [
      {
        id: "pill-strip",
        anchor: ".project-pills-region",
        placement: "top",
        titleKey: "lessons.addProject.pillStripTitle",
        bodyKey: "lessons.addProject.pillStripBody",
      },
      {
        id: "add-button",
        anchor: '[data-hint-anchor="add-project"]',
        placement: "left",
        titleKey: "lessons.addProject.addButtonTitle",
        bodyKey: "lessons.addProject.addButtonBody",
        task: {
          promptKey: "lessons.addProject.addButtonTask",
          hintKey: "lessons.addProject.addButtonTaskHint",
          appear: ".project-switcher-add-menu",
        },
      },
      {
        id: "add-menu",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.addProject.addMenuTitle",
        bodyKey: "lessons.addProject.addMenuBody",
      },
      {
        id: "new-dialog",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.addProject.newDialogTitle",
        bodyKey: "lessons.addProject.newDialogBody",
      },
      {
        id: "scaffold-create",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.addProject.scaffoldCreateTitle",
        bodyKey: "lessons.addProject.scaffoldCreateBody",
        task: {
          promptKey: "lessons.addProject.scaffoldCreateTask",
          hintKey: "lessons.addProject.scaffoldCreateTaskHint",
          grow: ".project-pill",
        },
      },
      {
        id: "publish-remote",
        anchor: ".project-pills-region",
        placement: "top",
        titleKey: "lessons.addProject.publishRemoteTitle",
        bodyKey: "lessons.addProject.publishRemoteBody",
      },
    ],
  },
  {
    id: "import-project",
    category: "basics",
    titleKey: "lessons.importProject.title",
    blurbKey: "lessons.importProject.blurb",
    steps: [
      {
        id: "open-add-menu",
        anchor: '[data-hint-anchor="add-project"]',
        placement: "top",
        titleKey: "lessons.importProject.openAddMenuTitle",
        bodyKey: "lessons.importProject.openAddMenuBody",
        task: {
          promptKey: "lessons.importProject.openAddMenuTask",
          hintKey: "lessons.importProject.openAddMenuTaskHint",
          appear: ".project-switcher-add-menu",
        },
      },
      {
        id: "pick-import",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.importProject.pickImportTitle",
        bodyKey: "lessons.importProject.pickImportBody",
      },
      {
        id: "browse-folder",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.importProject.browseFolderTitle",
        bodyKey: "lessons.importProject.browseFolderBody",
      },
      {
        id: "import-mode",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.importProject.importModeTitle",
        bodyKey: "lessons.importProject.importModeBody",
      },
      {
        id: "remote-import",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.importProject.remoteImportTitle",
        bodyKey: "lessons.importProject.remoteImportBody",
      },
      {
        id: "publish-remote",
        anchor: ".project-pills-region",
        placement: "top",
        titleKey: "lessons.importProject.publishRemoteTitle",
        bodyKey: "lessons.importProject.publishRemoteBody",
      },
    ],
  },
  {
    id: "add-tab",
    category: "basics",
    titleKey: "lessons.addTab.title",
    blurbKey: "lessons.addTab.blurb",
    steps: [
      {
        id: "find-plus",
        anchor: '[data-hint-anchor="tab-add"]',
        placement: "left",
        titleKey: "lessons.addTab.findPlusTitle",
        bodyKey: "lessons.addTab.findPlusBody",
        task: {
          promptKey: "lessons.addTab.findPlusTask",
          hintKey: "lessons.addTab.findPlusTaskHint",
          appear: ".tab-new-menu",
        },
      },
      {
        id: "the-menu",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.addTab.theMenuTitle",
        bodyKey: "lessons.addTab.theMenuBody",
      },
      {
        id: "shell-files",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.addTab.shellFilesTitle",
        bodyKey: "lessons.addTab.shellFilesBody",
        task: {
          promptKey: "lessons.addTab.shellFilesTask",
          hintKey: "lessons.addTab.shellFilesTaskHint",
          grow: ".tab-bar .tab",
        },
      },
      {
        id: "rename-close",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.addTab.renameCloseTitle",
        bodyKey: "lessons.addTab.renameCloseBody",
      },
    ],
  },
  {
    id: "native-viewer",
    category: "basics",
    titleKey: "lessons.nativeViewer.title",
    blurbKey: "lessons.nativeViewer.blurb",
    steps: [
      {
        id: "reveal-tree",
        anchor: '[data-hint-anchor="file-tree-edge"]',
        placement: "left",
        titleKey: "lessons.nativeViewer.revealTreeTitle",
        bodyKey: "lessons.nativeViewer.revealTreeBody",
        task: {
          promptKey: "lessons.nativeViewer.revealTreeTask",
          hintKey: "lessons.nativeViewer.revealTreeTaskHint",
          appear: ".side-panel.open",
        },
      },
      {
        id: "pin-panel",
        anchor: ".side-panel-pin",
        placement: "left",
        titleKey: "lessons.nativeViewer.pinPanelTitle",
        bodyKey: "lessons.nativeViewer.pinPanelBody",
        prepare: revealFilePanel,
      },
      {
        id: "open-file",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.nativeViewer.openFileTitle",
        bodyKey: "lessons.nativeViewer.openFileBody",
      },
      {
        id: "viewer-pane",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.nativeViewer.viewerPaneTitle",
        bodyKey: "lessons.nativeViewer.viewerPaneBody",
      },
      {
        id: "default-app",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.nativeViewer.defaultAppTitle",
        bodyKey: "lessons.nativeViewer.defaultAppBody",
      },
    ],
  },
  {
    id: "arrange-tabs",
    category: "basics",
    titleKey: "lessons.arrangeTabs.title",
    blurbKey: "lessons.arrangeTabs.blurb",
    steps: [
      {
        id: "intro",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.arrangeTabs.introTitle",
        bodyKey: "lessons.arrangeTabs.introBody",
      },
      {
        id: "tab-bar",
        anchor: ".tab-bar",
        placement: "bottom",
        titleKey: "lessons.arrangeTabs.tabBarTitle",
        bodyKey: "lessons.arrangeTabs.tabBarBody",
        task: {
          promptKey: "lessons.arrangeTabs.tabBarTask",
          hintKey: "lessons.arrangeTabs.tabBarTaskHint",
          click: ".tab-bar .tab",
        },
      },
      {
        id: "split",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.arrangeTabs.splitTitle",
        bodyKey: "lessons.arrangeTabs.splitBody",
      },
      {
        id: "drag-from-tree",
        anchor: '[data-hint-anchor="file-tree-edge"]',
        placement: "left",
        titleKey: "lessons.arrangeTabs.dragFromTreeTitle",
        bodyKey: "lessons.arrangeTabs.dragFromTreeBody",
        prepare: revealFilePanel,
      },
      {
        id: "detach",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.arrangeTabs.detachTitle",
        bodyKey: "lessons.arrangeTabs.detachBody",
      },
      {
        id: "drag-to-detached",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.arrangeTabs.dragToDetachedTitle",
        bodyKey: "lessons.arrangeTabs.dragToDetachedBody",
      },
      {
        id: "outro",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.arrangeTabs.outroTitle",
        bodyKey: "lessons.arrangeTabs.outroBody",
      },
    ],
  },
  {
    // The + menu is on every tab bar, so the task sits there; the search,
    // archive and stop rows are read as centered cards.
    id: "tabs-tidy",
    category: "basics",
    titleKey: "lessons.tabsTidy.title",
    blurbKey: "lessons.tabsTidy.blurb",
    steps: [
      {
        id: "open-menu",
        anchor: '[data-hint-anchor="tab-add"]',
        placement: "left",
        titleKey: "lessons.tabsTidy.openMenuTitle",
        bodyKey: "lessons.tabsTidy.openMenuBody",
        task: {
          promptKey: "lessons.tabsTidy.openMenuTask",
          hintKey: "lessons.tabsTidy.openMenuTaskHint",
          appear: ".tab-new-menu",
        },
      },
      {
        id: "search-tabs",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.tabsTidy.searchTabsTitle",
        bodyKey: "lessons.tabsTidy.searchTabsBody",
        bodyParams: () => ({ tabs: chord("searchTabs"), palette: chord("commandPalette") }),
      },
      {
        id: "archive",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.tabsTidy.archiveTitle",
        bodyKey: "lessons.tabsTidy.archiveBody",
      },
      {
        id: "restore",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.tabsTidy.restoreTitle",
        bodyKey: "lessons.tabsTidy.restoreBody",
      },
      {
        id: "stop-idle",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.tabsTidy.stopIdleTitle",
        bodyKey: "lessons.tabsTidy.stopIdleBody",
      },
    ],
  },
  {
    id: "keyboard-steering",
    category: "basics",
    titleKey: "lessons.keyboardSteering.title",
    blurbKey: "lessons.keyboardSteering.blurb",
    steps: [
      // The entry chord is the one control that is always there, so the task
      // sits here: entering the mode makes the legend appear, and the later
      // steps are then read with the real chips/badges on screen.
      {
        id: "enter-mode",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.keyboardSteering.enterModeTitle",
        bodyKey: "lessons.keyboardSteering.enterModeBody",
        task: {
          promptKey: "lessons.keyboardSteering.enterModeTask",
          hintKey: "lessons.keyboardSteering.enterModeTaskHint",
          appear: ".steering-bar",
        },
      },
      {
        id: "move-focus",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.keyboardSteering.moveFocusTitle",
        bodyKey: "lessons.keyboardSteering.moveFocusBody",
      },
      {
        id: "terminal-scroll",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.keyboardSteering.terminalScrollTitle",
        bodyKey: "lessons.keyboardSteering.terminalScrollBody",
      },
      {
        id: "stations",
        anchor: ".project-pills-region",
        placement: "top",
        titleKey: "lessons.keyboardSteering.stationsTitle",
        bodyKey: "lessons.keyboardSteering.stationsBody",
      },
      {
        id: "new-tabs",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.keyboardSteering.newTabsTitle",
        bodyKey: "lessons.keyboardSteering.newTabsBody",
      },
      {
        id: "agent-keys",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.keyboardSteering.agentKeysTitle",
        bodyKey: "lessons.keyboardSteering.agentKeysBody",
      },
      {
        id: "reader-views",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.keyboardSteering.readerViewsTitle",
        bodyKey: "lessons.keyboardSteering.readerViewsBody",
      },
      {
        id: "panels",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.keyboardSteering.panelsTitle",
        bodyKey: "lessons.keyboardSteering.panelsBody",
      },
      {
        id: "status-jumps",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.keyboardSteering.statusJumpsTitle",
        bodyKey: "lessons.keyboardSteering.statusJumpsBody",
      },
      {
        id: "settings",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.keyboardSteering.settingsTitle",
        bodyKey: "lessons.keyboardSteering.settingsBody",
      },
      {
        id: "exits",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.keyboardSteering.exitsTitle",
        bodyKey: "lessons.keyboardSteering.exitsBody",
      },
      {
        id: "cheat-sheet",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.keyboardSteering.cheatSheetTitle",
        bodyKey: "lessons.keyboardSteering.cheatSheetBody",
      },
      {
        id: "project-cycle",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.keyboardSteering.projectCycleTitle",
        bodyKey: "lessons.keyboardSteering.projectCycleBody",
        bodyParams: () => ({ modifier: modifierLabel(), ...projectCycleLabels() }),
      },
    ],
  },
  {
    id: "yaml-viewer",
    category: "basics",
    titleKey: "lessons.yamlViewer.title",
    blurbKey: "lessons.yamlViewer.blurb",
    steps: [
      {
        id: "open-yaml",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.yamlViewer.openYamlTitle",
        bodyKey: "lessons.yamlViewer.openYamlBody",
        task: {
          promptKey: "lessons.yamlViewer.openYamlTask",
          hintKey: "lessons.yamlViewer.openYamlTaskHint",
          appear: ".file-viewer-header",
        },
      },
      {
        id: "three-views",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.yamlViewer.threeViewsTitle",
        bodyKey: "lessons.yamlViewer.threeViewsBody",
      },
      {
        id: "drill-cards",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.yamlViewer.drillCardsTitle",
        bodyKey: "lessons.yamlViewer.drillCardsBody",
      },
      {
        id: "edit-safely",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.yamlViewer.editSafelyTitle",
        bodyKey: "lessons.yamlViewer.editSafelyBody",
      },
      {
        id: "copy-paste",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.yamlViewer.copyPasteTitle",
        bodyKey: "lessons.yamlViewer.copyPasteBody",
      },
    ],
  },
  {
    id: "pdf-viewer",
    category: "basics",
    titleKey: "lessons.pdfViewer.title",
    blurbKey: "lessons.pdfViewer.blurb",
    steps: [
      {
        id: "open-pdf",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.pdfViewer.openPdfTitle",
        bodyKey: "lessons.pdfViewer.openPdfBody",
        task: {
          promptKey: "lessons.pdfViewer.openPdfTask",
          hintKey: "lessons.pdfViewer.openPdfTaskHint",
          appear: ".file-viewer-header",
        },
      },
      {
        id: "contents",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.pdfViewer.contentsTitle",
        bodyKey: "lessons.pdfViewer.contentsBody",
      },
      {
        id: "page-tools",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.pdfViewer.pageToolsTitle",
        bodyKey: "lessons.pdfViewer.pageToolsBody",
      },
      {
        id: "annotate",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.pdfViewer.annotateTitle",
        bodyKey: "lessons.pdfViewer.annotateBody",
      },
      {
        id: "redact",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.pdfViewer.redactTitle",
        bodyKey: "lessons.pdfViewer.redactBody",
      },
      {
        id: "save-pdf",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.pdfViewer.savePdfTitle",
        bodyKey: "lessons.pdfViewer.savePdfBody",
      },
      {
        id: "synctex",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.pdfViewer.synctexTitle",
        bodyKey: "lessons.pdfViewer.synctexBody",
      },
    ],
  },
  {
    id: "tex-workspace",
    category: "basics",
    titleKey: "lessons.texWorkspace.title",
    blurbKey: "lessons.texWorkspace.blurb",
    steps: [
      {
        id: "open-tex",
        anchor: '[data-hint-anchor="file-tree-edge"]',
        placement: "left",
        titleKey: "lessons.texWorkspace.openTexTitle",
        bodyKey: "lessons.texWorkspace.openTexBody",
        task: {
          promptKey: "lessons.texWorkspace.openTexTask",
          hintKey: "lessons.texWorkspace.openTexTaskHint",
          appear: ".file-viewer-header",
        },
        prepare: revealFilePanel,
      },
      {
        id: "structure",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.texWorkspace.structureTitle",
        bodyKey: "lessons.texWorkspace.structureBody",
      },
      {
        id: "compile",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.texWorkspace.compileTitle",
        bodyKey: "lessons.texWorkspace.compileBody",
      },
      {
        id: "pdf-tab",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.texWorkspace.pdfTabTitle",
        bodyKey: "lessons.texWorkspace.pdfTabBody",
      },
      {
        id: "errors",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.texWorkspace.errorsTitle",
        bodyKey: "lessons.texWorkspace.errorsBody",
      },
      {
        id: "no-engine",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.texWorkspace.noEngineTitle",
        bodyKey: "lessons.texWorkspace.noEngineBody",
      },
    ],
  },
  {
    id: "deck-presenter",
    category: "basics",
    titleKey: "lessons.deckPresenter.title",
    blurbKey: "lessons.deckPresenter.blurb",
    steps: [
      {
        id: "new-deck",
        anchor: '[data-hint-anchor="file-tree-edge"]',
        placement: "left",
        titleKey: "lessons.deckPresenter.newDeckTitle",
        bodyKey: "lessons.deckPresenter.newDeckBody",
        task: {
          promptKey: "lessons.deckPresenter.newDeckTask",
          hintKey: "lessons.deckPresenter.newDeckTaskHint",
          appear: ".file-viewer-header",
        },
        prepare: revealFilePanel,
      },
      {
        id: "what-a-deck-is",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.deckPresenter.whatADeckIsTitle",
        bodyKey: "lessons.deckPresenter.whatADeckIsBody",
      },
      {
        id: "layers",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.deckPresenter.layersTitle",
        bodyKey: "lessons.deckPresenter.layersBody",
        bodyParams: () => ({ modifier: modifierLabel() }),
      },
      {
        id: "builds",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.deckPresenter.buildsTitle",
        bodyKey: "lessons.deckPresenter.buildsBody",
      },
      {
        id: "present",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.deckPresenter.presentTitle",
        bodyKey: "lessons.deckPresenter.presentBody",
      },
      {
        id: "audience",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.deckPresenter.audienceTitle",
        bodyKey: "lessons.deckPresenter.audienceBody",
      },
      {
        id: "export-flag",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.deckPresenter.exportFlagTitle",
        bodyKey: "lessons.deckPresenter.exportFlagBody",
      },
    ],
  },
  {
    id: "run-python",
    category: "basics",
    titleKey: "lessons.runPython.title",
    blurbKey: "lessons.runPython.blurb",
    steps: [
      {
        id: "open-py",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.runPython.openPyTitle",
        bodyKey: "lessons.runPython.openPyBody",
        task: {
          promptKey: "lessons.runPython.openPyTask",
          hintKey: "lessons.runPython.openPyTaskHint",
          appear: ".file-viewer-header",
        },
      },
      {
        id: "run-file",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.runPython.runFileTitle",
        bodyKey: "lessons.runPython.runFileBody",
        // Its Ctrl+C interrupts the running program, on a Mac too.
        terminalKeys: true,
      },
      {
        id: "breakpoints",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.runPython.breakpointsTitle",
        bodyKey: "lessons.runPython.breakpointsBody",
      },
      {
        id: "debug-file",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.runPython.debugFileTitle",
        bodyKey: "lessons.runPython.debugFileBody",
      },
      {
        id: "go-to-def",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.runPython.goToDefTitle",
        bodyKey: "lessons.runPython.goToDefBody",
        bodyParams: () => ({ modifier: modifierLabel() }),
      },
    ],
  },
  {
    id: "file-search",
    category: "basics",
    titleKey: "lessons.fileSearch.title",
    blurbKey: "lessons.fileSearch.blurb",
    steps: [
      {
        id: "reveal-tree",
        anchor: '[data-hint-anchor="file-tree-edge"]',
        placement: "left",
        titleKey: "lessons.fileSearch.revealTreeTitle",
        bodyKey: "lessons.fileSearch.revealTreeBody",
        task: {
          promptKey: "lessons.fileSearch.revealTreeTask",
          hintKey: "lessons.fileSearch.revealTreeTaskHint",
          appear: ".side-panel.open",
        },
      },
      {
        id: "name-vs-content",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.fileSearch.nameVsContentTitle",
        bodyKey: "lessons.fileSearch.nameVsContentBody",
      },
      {
        id: "jump-and-open",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.fileSearch.jumpAndOpenTitle",
        bodyKey: "lessons.fileSearch.jumpAndOpenBody",
      },
      {
        id: "scope-root",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.fileSearch.scopeRootTitle",
        bodyKey: "lessons.fileSearch.scopeRootBody",
      },
    ],
  },
  {
    id: "browser",
    category: "basics",
    titleKey: "lessons.browserLesson.title",
    blurbKey: "lessons.browserLesson.blurb",
    steps: [
      {
        id: "open-tab",
        anchor: '[data-hint-anchor="tab-add"]',
        placement: "left",
        titleKey: "lessons.browserLesson.openTabTitle",
        bodyKey: "lessons.browserLesson.openTabBody",
        task: {
          promptKey: "lessons.browserLesson.openTabTask",
          hintKey: "lessons.browserLesson.openTabTaskHint",
          appear: ".tab-new-menu",
        },
      },
      {
        id: "reader-mode",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.browserLesson.readerModeTitle",
        bodyKey: "lessons.browserLesson.readerModeBody",
      },
      {
        id: "address-bar",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.browserLesson.addressBarTitle",
        bodyKey: "lessons.browserLesson.addressBarBody",
      },
      {
        id: "live-page",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.browserLesson.livePageTitle",
        bodyKey: "lessons.browserLesson.livePageBody",
      },
      {
        id: "downloads",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.browserLesson.downloadsTitle",
        bodyKey: "lessons.browserLesson.downloadsBody",
      },
      {
        id: "resume-clear",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.browserLesson.resumeClearTitle",
        bodyKey: "lessons.browserLesson.resumeClearBody",
      },
    ],
  },
  {
    id: "printing",
    category: "basics",
    titleKey: "lessons.printingLesson.title",
    blurbKey: "lessons.printingLesson.blurb",
    steps: [
      {
        id: "open-tab",
        anchor: '[data-hint-anchor="tab-add"]',
        placement: "left",
        titleKey: "lessons.printingLesson.openTabTitle",
        bodyKey: "lessons.printingLesson.openTabBody",
        task: {
          promptKey: "lessons.printingLesson.openTabTask",
          hintKey: "lessons.printingLesson.openTabTaskHint",
          appear: ".tab-new-menu",
        },
      },
      {
        id: "printers",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.printingLesson.printersTitle",
        bodyKey: "lessons.printingLesson.printersBody",
      },
      {
        id: "queue",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.printingLesson.queueTitle",
        bodyKey: "lessons.printingLesson.queueBody",
      },
      {
        id: "what-it-isnt",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.printingLesson.whatItIsntTitle",
        bodyKey: "lessons.printingLesson.whatItIsntBody",
      },
    ],
  },
  {
    id: "calendar",
    category: "basics",
    titleKey: "lessons.calendarLesson.title",
    blurbKey: "lessons.calendarLesson.blurb",
    steps: [
      {
        id: "open-calendar",
        anchor: '[data-hint-anchor="tab-add"]',
        placement: "left",
        titleKey: "lessons.calendarLesson.openCalendarTitle",
        bodyKey: "lessons.calendarLesson.openCalendarBody",
        task: {
          promptKey: "lessons.calendarLesson.openCalendarTask",
          hintKey: "lessons.calendarLesson.openCalendarTaskHint",
          appear: ".tab-new-menu",
        },
      },
      {
        id: "views",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.calendarLesson.viewsTitle",
        bodyKey: "lessons.calendarLesson.viewsBody",
      },
      {
        id: "drag-create",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.calendarLesson.dragCreateTitle",
        bodyKey: "lessons.calendarLesson.dragCreateBody",
      },
      {
        id: "event-editor",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.calendarLesson.eventEditorTitle",
        bodyKey: "lessons.calendarLesson.eventEditorBody",
      },
      {
        id: "caldav",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.calendarLesson.caldavTitle",
        bodyKey: "lessons.calendarLesson.caldavBody",
      },
      {
        id: "ics",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.calendarLesson.icsTitle",
        bodyKey: "lessons.calendarLesson.icsBody",
      },
    ],
  },
  {
    id: "todo-board",
    category: "basics",
    titleKey: "lessons.todoBoardLesson.title",
    blurbKey: "lessons.todoBoardLesson.blurb",
    steps: [
      {
        id: "open-board",
        anchor: ".todo-indicator-btn",
        placement: "left",
        titleKey: "lessons.todoBoardLesson.openBoardTitle",
        bodyKey: "lessons.todoBoardLesson.openBoardBody",
        task: {
          promptKey: "lessons.todoBoardLesson.openBoardTask",
          hintKey: "lessons.todoBoardLesson.openBoardTaskHint",
        },
      },
      {
        id: "same-store",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.todoBoardLesson.sameStoreTitle",
        bodyKey: "lessons.todoBoardLesson.sameStoreBody",
      },
      {
        id: "columns",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.todoBoardLesson.columnsTitle",
        bodyKey: "lessons.todoBoardLesson.columnsBody",
      },
      {
        id: "card",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.todoBoardLesson.cardTitle",
        bodyKey: "lessons.todoBoardLesson.cardBody",
      },
      {
        id: "filters",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.todoBoardLesson.filtersTitle",
        bodyKey: "lessons.todoBoardLesson.filtersBody",
      },
      {
        id: "rails",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.todoBoardLesson.railsTitle",
        bodyKey: "lessons.todoBoardLesson.railsBody",
      },
    ],
  },
  {
    id: "mail",
    category: "basics",
    titleKey: "lessons.mailLesson.title",
    blurbKey: "lessons.mailLesson.blurb",
    steps: [
      {
        id: "open-mail",
        anchor: ".mail-indicator-btn",
        placement: "left",
        titleKey: "lessons.mailLesson.openMailTitle",
        bodyKey: "lessons.mailLesson.openMailBody",
        task: {
          promptKey: "lessons.mailLesson.openMailTask",
          hintKey: "lessons.mailLesson.openMailTaskHint",
        },
      },
      {
        id: "add-account",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.mailLesson.addAccountTitle",
        bodyKey: "lessons.mailLesson.addAccountBody",
      },
      {
        id: "read",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.mailLesson.readTitle",
        bodyKey: "lessons.mailLesson.readBody",
      },
      {
        id: "filters",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.mailLesson.filtersTitle",
        bodyKey: "lessons.mailLesson.filtersBody",
      },
      {
        id: "local-ai",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.mailLesson.localAiTitle",
        bodyKey: "lessons.mailLesson.localAiBody",
      },
      {
        id: "encryption",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.mailLesson.encryptionTitle",
        bodyKey: "lessons.mailLesson.encryptionBody",
      },
      {
        id: "pgp",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.mailLesson.pgpTitle",
        bodyKey: "lessons.mailLesson.pgpBody",
      },
    ],
  },
  {
    id: "usage-recap",
    category: "basics",
    titleKey: "lessons.usageRecap.title",
    blurbKey: "lessons.usageRecap.blurb",
    steps: [
      {
        id: "what-it-is",
        anchor: ".project-pills-region",
        placement: "top",
        titleKey: "lessons.usageRecap.whatItIsTitle",
        bodyKey: "lessons.usageRecap.whatItIsBody",
      },
      {
        id: "when-it-opens",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.usageRecap.whenItOpensTitle",
        bodyKey: "lessons.usageRecap.whenItOpensBody",
      },
      {
        id: "windows",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.usageRecap.windowsTitle",
        bodyKey: "lessons.usageRecap.windowsBody",
      },
      {
        id: "open-anytime",
        anchor: '[data-hint-anchor="settings"]',
        placement: "bottom",
        titleKey: "lessons.usageRecap.openAnytimeTitle",
        bodyKey: "lessons.usageRecap.openAnytimeBody",
        task: {
          promptKey: "lessons.usageRecap.openAnytimeTask",
          hintKey: "lessons.usageRecap.openAnytimeTaskHint",
          appear: ".settings-dialog",
        },
      },
    ],
  },

  // ── Agents & models ─────────────────────────────────────────────────────
  {
    id: "install-agent",
    category: "agentsModels",
    titleKey: "lessons.installAgent.title",
    blurbKey: "lessons.installAgent.blurb",
    steps: [
      {
        id: "open-add-menu",
        anchor: '[data-hint-anchor="tab-add"]',
        placement: "left",
        titleKey: "lessons.installAgent.openAddMenuTitle",
        bodyKey: "lessons.installAgent.openAddMenuBody",
        task: {
          promptKey: "lessons.installAgent.openAddMenuTask",
          hintKey: "lessons.installAgent.openAddMenuTaskHint",
          appear: ".tab-new-menu",
        },
      },
      {
        id: "pick-from-list",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.installAgent.pickFromListTitle",
        bodyKey: "lessons.installAgent.pickFromListBody",
      },
      {
        id: "reader",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.installAgent.readerTitle",
        bodyKey: "lessons.installAgent.readerBody",
      },
      {
        id: "only-installed",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.installAgent.onlyInstalledTitle",
        bodyKey: "lessons.installAgent.onlyInstalledBody",
      },
      {
        id: "manage-agents",
        anchor: '[data-hint-anchor="settings"]',
        placement: "bottom",
        titleKey: "lessons.installAgent.manageAgentsTitle",
        bodyKey: "lessons.installAgent.manageAgentsBody",
      },
      {
        id: "set-default",
        anchor: '[data-hint-anchor="settings"]',
        placement: "bottom",
        titleKey: "lessons.installAgent.setDefaultTitle",
        bodyKey: "lessons.installAgent.setDefaultBody",
      },
    ],
  },
  {
    // The Chat's controls only exist on an agent tab, so the one task is the
    // + menu that starts one; the views are read as centered cards.
    id: "agent-chat",
    category: "agentsModels",
    titleKey: "lessons.agentChat.title",
    blurbKey: "lessons.agentChat.blurb",
    steps: [
      {
        id: "open-agent",
        anchor: '[data-hint-anchor="tab-add"]',
        placement: "left",
        titleKey: "lessons.agentChat.openAgentTitle",
        bodyKey: "lessons.agentChat.openAgentBody",
        task: {
          promptKey: "lessons.agentChat.openAgentTask",
          hintKey: "lessons.agentChat.openAgentTaskHint",
          appear: ".tab-new-menu",
        },
      },
      {
        id: "view-strip",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.agentChat.viewStripTitle",
        bodyKey: "lessons.agentChat.viewStripBody",
      },
      {
        id: "composer",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.agentChat.composerTitle",
        bodyKey: "lessons.agentChat.composerBody",
      },
      {
        id: "data-tab",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.agentChat.dataTabTitle",
        bodyKey: "lessons.agentChat.dataTabBody",
      },
      {
        id: "top-bar",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.agentChat.topBarTitle",
        bodyKey: "lessons.agentChat.topBarBody",
      },
    ],
  },
  {
    id: "local-model",
    category: "agentsModels",
    titleKey: "lessons.localModel.title",
    blurbKey: "lessons.localModel.blurb",
    steps: [
      {
        id: "brain-button",
        anchor: ".local-model-btn",
        placement: "left",
        titleKey: "lessons.localModel.brainButtonTitle",
        bodyKey: "lessons.localModel.brainButtonBody",
        task: {
          promptKey: "lessons.localModel.brainButtonTask",
          hintKey: "lessons.localModel.brainButtonTaskHint",
          appear: ".local-model-menu",
        },
      },
      {
        id: "pick-default",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.localModel.pickDefaultTitle",
        bodyKey: "lessons.localModel.pickDefaultBody",
      },
      {
        id: "role-chips",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.localModel.roleChipsTitle",
        bodyKey: "lessons.localModel.roleChipsBody",
      },
      {
        id: "manage-models",
        anchor: '[data-hint-anchor="settings"]',
        placement: "bottom",
        titleKey: "lessons.localModel.manageModelsTitle",
        bodyKey: "lessons.localModel.manageModelsBody",
      },
      {
        id: "agents-section",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.localModel.agentsSectionTitle",
        bodyKey: "lessons.localModel.agentsSectionBody",
      },
      {
        id: "use-autocomplete",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.localModel.useAutocompleteTitle",
        bodyKey: "lessons.localModel.useAutocompleteBody",
        bodyParams: () => ({ modifier: modifierLabel() }),
      },
    ],
  },
  {
    id: "add-local-model",
    category: "agentsModels",
    titleKey: "lessons.addLocalModel.title",
    blurbKey: "lessons.addLocalModel.blurb",
    steps: [
      {
        id: "open-brain",
        anchor: ".local-model-btn",
        placement: "left",
        titleKey: "lessons.addLocalModel.openBrainTitle",
        bodyKey: "lessons.addLocalModel.openBrainBody",
        task: {
          promptKey: "lessons.addLocalModel.openBrainTask",
          hintKey: "lessons.addLocalModel.openBrainTaskHint",
          appear: ".local-model-menu",
        },
      },
      {
        id: "manage-models",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.addLocalModel.manageModelsTitle",
        bodyKey: "lessons.addLocalModel.manageModelsBody",
      },
      {
        id: "pull-from-catalog",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.addLocalModel.pullFromCatalogTitle",
        bodyKey: "lessons.addLocalModel.pullFromCatalogBody",
      },
      {
        id: "pull-by-name",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.addLocalModel.pullByNameTitle",
        bodyKey: "lessons.addLocalModel.pullByNameBody",
      },
      {
        id: "manage-agents",
        anchor: '[data-hint-anchor="settings"]',
        placement: "bottom",
        titleKey: "lessons.addLocalModel.manageAgentsTitle",
        bodyKey: "lessons.addLocalModel.manageAgentsBody",
      },
    ],
  },
  {
    // The chip button's click opens the Models view (its hover, the menu the
    // other model lessons use), so the task waits for the view itself.
    id: "local-runtimes",
    category: "agentsModels",
    experiment: "other_runtimes",
    titleKey: "lessons.localRuntimes.title",
    blurbKey: "lessons.localRuntimes.blurb",
    steps: [
      {
        id: "open-models",
        anchor: ".local-model-btn",
        placement: "left",
        titleKey: "lessons.localRuntimes.openModelsTitle",
        bodyKey: "lessons.localRuntimes.openModelsBody",
        task: {
          promptKey: "lessons.localRuntimes.openModelsTask",
          hintKey: "lessons.localRuntimes.openModelsTaskHint",
          appear: ".app-view-models",
        },
      },
      {
        id: "add-runtime",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.localRuntimes.addRuntimeTitle",
        bodyKey: "lessons.localRuntimes.addRuntimeBody",
      },
      {
        id: "runtime-tab",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.localRuntimes.runtimeTabTitle",
        bodyKey: "lessons.localRuntimes.runtimeTabBody",
      },
      {
        id: "open-with",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.localRuntimes.openWithTitle",
        bodyKey: "lessons.localRuntimes.openWithBody",
      },
      {
        id: "not-local",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.localRuntimes.notLocalTitle",
        bodyKey: "lessons.localRuntimes.notLocalBody",
      },
    ],
  },
  {
    // Starts from the side panel (always there): its tree and Git view lead
    // to the diff viewer; an agent's Diffs view and its notes are cards.
    id: "review-changes",
    category: "agentsModels",
    titleKey: "lessons.reviewChanges.title",
    blurbKey: "lessons.reviewChanges.blurb",
    steps: [
      {
        id: "reveal-tree",
        anchor: '[data-hint-anchor="file-tree-edge"]',
        placement: "left",
        titleKey: "lessons.reviewChanges.revealTreeTitle",
        bodyKey: "lessons.reviewChanges.revealTreeBody",
        task: {
          promptKey: "lessons.reviewChanges.revealTreeTask",
          hintKey: "lessons.reviewChanges.revealTreeTaskHint",
          appear: ".side-panel.open",
        },
      },
      {
        id: "show-diff",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.reviewChanges.showDiffTitle",
        bodyKey: "lessons.reviewChanges.showDiffBody",
      },
      {
        id: "diff-viewer",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.reviewChanges.diffViewerTitle",
        bodyKey: "lessons.reviewChanges.diffViewerBody",
      },
      {
        id: "agent-diffs",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.reviewChanges.agentDiffsTitle",
        bodyKey: "lessons.reviewChanges.agentDiffsBody",
      },
      {
        id: "notes",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.reviewChanges.notesTitle",
        bodyKey: "lessons.reviewChanges.notesBody",
      },
      {
        id: "checkpoints",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.reviewChanges.checkpointsTitle",
        bodyKey: "lessons.reviewChanges.checkpointsBody",
      },
    ],
  },
  {
    // A limit notice, a tab menu and the Chat's Schedule only exist on an
    // agent tab: they are cards. The task is the side panel, whose Agents
    // view holds each tab's Continue switch.
    id: "usage-limits",
    category: "agentsModels",
    titleKey: "lessons.usageLimits.title",
    blurbKey: "lessons.usageLimits.blurb",
    steps: [
      {
        id: "limit-bar",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.usageLimits.limitBarTitle",
        bodyKey: "lessons.usageLimits.limitBarBody",
      },
      {
        id: "limit-notice",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.usageLimits.limitNoticeTitle",
        bodyKey: "lessons.usageLimits.limitNoticeBody",
      },
      {
        id: "new-session",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.usageLimits.newSessionTitle",
        bodyKey: "lessons.usageLimits.newSessionBody",
      },
      {
        id: "after-reset",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.usageLimits.afterResetTitle",
        bodyKey: "lessons.usageLimits.afterResetBody",
      },
      {
        id: "auto-continue",
        anchor: '[data-hint-anchor="file-tree-edge"]',
        placement: "left",
        titleKey: "lessons.usageLimits.autoContinueTitle",
        bodyKey: "lessons.usageLimits.autoContinueBody",
        task: {
          promptKey: "lessons.usageLimits.autoContinueTask",
          hintKey: "lessons.usageLimits.autoContinueTaskHint",
          appear: ".side-panel.open",
        },
      },
    ],
  },

  // ── Advanced ────────────────────────────────────────────────────────────
  {
    id: "skills-library",
    category: "agentsModels",
    titleKey: "lessons.skillsLesson.title",
    blurbKey: "lessons.skillsLesson.blurb",
    steps: [
      {
        id: "open-library",
        anchor: '[data-hint-anchor="tab-add"]',
        placement: "left",
        titleKey: "lessons.skillsLesson.openLibraryTitle",
        bodyKey: "lessons.skillsLesson.openLibraryBody",
        task: {
          promptKey: "lessons.skillsLesson.openLibraryTask",
          hintKey: "lessons.skillsLesson.openLibraryTaskHint",
          appear: ".tab-new-menu",
        },
      },
      {
        id: "sources",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.skillsLesson.sourcesTitle",
        bodyKey: "lessons.skillsLesson.sourcesBody",
      },
      {
        id: "browse",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.skillsLesson.browseTitle",
        bodyKey: "lessons.skillsLesson.browseBody",
      },
      {
        id: "scope",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.skillsLesson.scopeTitle",
        bodyKey: "lessons.skillsLesson.scopeBody",
      },
      {
        id: "scripts",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.skillsLesson.scriptsTitle",
        bodyKey: "lessons.skillsLesson.scriptsBody",
      },
      {
        id: "uninstall",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.skillsLesson.uninstallTitle",
        bodyKey: "lessons.skillsLesson.uninstallBody",
      },
    ],
  },
  {
    id: "tour-remote",
    category: "advanced",
    titleKey: "lessons.tourRemote.title",
    blurbKey: "lessons.tourRemote.blurb",
    steps: ADVANCED_TOUR_STEPS,
  },
  {
    id: "project-boxes",
    category: "advanced",
    titleKey: "lessons.projectBoxes.title",
    blurbKey: "lessons.projectBoxes.blurb",
    steps: [
      {
        id: "why-boxes",
        anchor: ".project-pills-region",
        placement: "top",
        titleKey: "lessons.projectBoxes.whyBoxesTitle",
        bodyKey: "lessons.projectBoxes.whyBoxesBody",
      },
      {
        id: "new-box",
        anchor: '[data-hint-anchor="add-project"]',
        placement: "left",
        titleKey: "lessons.projectBoxes.newBoxTitle",
        bodyKey: "lessons.projectBoxes.newBoxBody",
        task: {
          promptKey: "lessons.projectBoxes.newBoxTask",
          hintKey: "lessons.projectBoxes.newBoxTaskHint",
          appear: ".project-switcher-add-menu",
        },
      },
      {
        id: "assign-members",
        anchor: ".project-pills-region",
        placement: "top",
        titleKey: "lessons.projectBoxes.assignMembersTitle",
        bodyKey: "lessons.projectBoxes.assignMembersBody",
      },
      {
        id: "box-dropdown",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.projectBoxes.boxDropdownTitle",
        bodyKey: "lessons.projectBoxes.boxDropdownBody",
      },
      {
        id: "box-scope",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.projectBoxes.boxScopeTitle",
        bodyKey: "lessons.projectBoxes.boxScopeBody",
      },
      {
        id: "hide-projects",
        anchor: ".project-pills-region",
        placement: "top",
        titleKey: "lessons.projectBoxes.hideProjectsTitle",
        bodyKey: "lessons.projectBoxes.hideProjectsBody",
      },
      {
        id: "member-chip",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.projectBoxes.memberChipTitle",
        bodyKey: "lessons.projectBoxes.memberChipBody",
      },
      {
        id: "side-panel",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.projectBoxes.sidePanelTitle",
        bodyKey: "lessons.projectBoxes.sidePanelBody",
      },
    ],
  },
  {
    id: "docker-sandbox",
    category: "advanced",
    titleKey: "lessons.dockerSandbox.title",
    blurbKey: "lessons.dockerSandbox.blurb",
    steps: [
      {
        id: "why-sandbox",
        anchor: ".project-pills-region",
        placement: "top",
        titleKey: "lessons.dockerSandbox.whySandboxTitle",
        bodyKey: "lessons.dockerSandbox.whySandboxBody",
      },
      {
        id: "open-pill-menu",
        anchor: ".project-pills-region",
        placement: "top",
        titleKey: "lessons.dockerSandbox.openPillMenuTitle",
        bodyKey: "lessons.dockerSandbox.openPillMenuBody",
        task: {
          promptKey: "lessons.dockerSandbox.openPillMenuTask",
          hintKey: "lessons.dockerSandbox.openPillMenuTaskHint",
          appear: ".context-menu",
        },
      },
      {
        id: "flip-toggle",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.dockerSandbox.flipToggleTitle",
        bodyKey: "lessons.dockerSandbox.flipToggleBody",
      },
      {
        id: "scope",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.dockerSandbox.scopeTitle",
        bodyKey: "lessons.dockerSandbox.scopeBody",
      },
      {
        id: "image",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.dockerSandbox.imageTitle",
        bodyKey: "lessons.dockerSandbox.imageBody",
      },
      {
        id: "lifetime",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.dockerSandbox.lifetimeTitle",
        bodyKey: "lessons.dockerSandbox.lifetimeBody",
      },
    ],
  },
  {
    id: "vm-project",
    category: "advanced",
    titleKey: "lessons.vmProject.title",
    blurbKey: "lessons.vmProject.blurb",
    steps: [
      {
        id: "why-vm",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.vmProject.whyVmTitle",
        bodyKey: "lessons.vmProject.whyVmBody",
      },
      {
        id: "at-creation",
        anchor: '[data-hint-anchor="add-project"]',
        placement: "left",
        titleKey: "lessons.vmProject.atCreationTitle",
        bodyKey: "lessons.vmProject.atCreationBody",
        task: {
          promptKey: "lessons.vmProject.atCreationTask",
          hintKey: "lessons.vmProject.atCreationTaskHint",
          appear: ".project-switcher-add-menu",
        },
      },
      {
        id: "base-image",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.vmProject.baseImageTitle",
        bodyKey: "lessons.vmProject.baseImageBody",
      },
      {
        id: "how-it-runs",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.vmProject.howItRunsTitle",
        bodyKey: "lessons.vmProject.howItRunsBody",
      },
      {
        id: "egress",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.vmProject.egressTitle",
        bodyKey: "lessons.vmProject.egressBody",
      },
      {
        id: "lifecycle",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.vmProject.lifecycleTitle",
        bodyKey: "lessons.vmProject.lifecycleBody",
      },
    ],
  },
  {
    id: "add-ssh-project",
    category: "advanced",
    titleKey: "lessons.addSshProject.title",
    blurbKey: "lessons.addSshProject.blurb",
    steps: [
      {
        id: "open-add-menu",
        anchor: '[data-hint-anchor="add-project"]',
        placement: "left",
        titleKey: "lessons.addSshProject.openAddMenuTitle",
        bodyKey: "lessons.addSshProject.openAddMenuBody",
        task: {
          promptKey: "lessons.addSshProject.openAddMenuTask",
          hintKey: "lessons.addSshProject.openAddMenuTaskHint",
          appear: ".project-switcher-add-menu",
        },
      },
      {
        id: "flip-ssh-toggle",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.addSshProject.flipSshToggleTitle",
        bodyKey: "lessons.addSshProject.flipSshToggleBody",
      },
      {
        id: "optional-vpn",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.addSshProject.optionalVpnTitle",
        bodyKey: "lessons.addSshProject.optionalVpnBody",
      },
      {
        id: "connect-ssh",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.addSshProject.connectSshTitle",
        bodyKey: "lessons.addSshProject.connectSshBody",
      },
      {
        id: "browse-remote",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.addSshProject.browseRemoteTitle",
        bodyKey: "lessons.addSshProject.browseRemoteBody",
      },
      {
        id: "create-mount",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.addSshProject.createMountTitle",
        bodyKey: "lessons.addSshProject.createMountBody",
      },
    ],
  },
  {
    id: "ssh-via-openvpn",
    category: "advanced",
    titleKey: "lessons.sshViaOpenvpn.title",
    blurbKey: "lessons.sshViaOpenvpn.blurb",
    steps: [
      {
        id: "open-add-menu",
        anchor: '[data-hint-anchor="add-project"]',
        placement: "left",
        titleKey: "lessons.sshViaOpenvpn.openAddMenuTitle",
        bodyKey: "lessons.sshViaOpenvpn.openAddMenuBody",
        task: {
          promptKey: "lessons.sshViaOpenvpn.openAddMenuTask",
          hintKey: "lessons.sshViaOpenvpn.openAddMenuTaskHint",
          appear: ".project-switcher-add-menu",
        },
      },
      {
        id: "flip-ssh-toggle",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.sshViaOpenvpn.flipSshToggleTitle",
        bodyKey: "lessons.sshViaOpenvpn.flipSshToggleBody",
      },
      {
        id: "enable-vpn",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.sshViaOpenvpn.enableVpnTitle",
        bodyKey: "lessons.sshViaOpenvpn.enableVpnBody",
      },
      {
        id: "pick-ovpn",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.sshViaOpenvpn.pickOvpnTitle",
        bodyKey: "lessons.sshViaOpenvpn.pickOvpnBody",
      },
      {
        id: "connect-vpn",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.sshViaOpenvpn.connectVpnTitle",
        bodyKey: "lessons.sshViaOpenvpn.connectVpnBody",
      },
      {
        id: "connect-ssh",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.sshViaOpenvpn.connectSshTitle",
        bodyKey: "lessons.sshViaOpenvpn.connectSshBody",
      },
      {
        id: "browse-and-create",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.sshViaOpenvpn.browseAndCreateTitle",
        bodyKey: "lessons.sshViaOpenvpn.browseAndCreateBody",
      },
    ],
  },
  {
    id: "vpn-tunnel",
    category: "advanced",
    titleKey: "lessons.vpnTunnel.title",
    blurbKey: "lessons.vpnTunnel.blurb",
    steps: [
      {
        id: "machine-wide",
        anchor: ".vpn-indicator-btn",
        placement: "left",
        titleKey: "lessons.vpnTunnel.machineWideTitle",
        bodyKey: "lessons.vpnTunnel.machineWideBody",
        task: {
          promptKey: "lessons.vpnTunnel.machineWideTask",
          hintKey: "lessons.vpnTunnel.machineWideTaskHint",
        },
      },
      {
        id: "add-config",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.vpnTunnel.addConfigTitle",
        bodyKey: "lessons.vpnTunnel.addConfigBody",
      },
      {
        id: "up-down",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.vpnTunnel.upDownTitle",
        bodyKey: "lessons.vpnTunnel.upDownBody",
      },
      {
        id: "auto-launch",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.vpnTunnel.autoLaunchTitle",
        bodyKey: "lessons.vpnTunnel.autoLaunchBody",
      },
    ],
  },
  {
    id: "extend-to-remote",
    category: "advanced",
    titleKey: "lessons.extendToRemote.title",
    blurbKey: "lessons.extendToRemote.blurb",
    steps: [
      {
        id: "why-extend",
        anchor: ".project-pills-region",
        placement: "top",
        titleKey: "lessons.extendToRemote.whyExtendTitle",
        bodyKey: "lessons.extendToRemote.whyExtendBody",
      },
      {
        id: "right-click-pill",
        anchor: ".project-pills-region",
        placement: "top",
        titleKey: "lessons.extendToRemote.rightClickPillTitle",
        bodyKey: "lessons.extendToRemote.rightClickPillBody",
        task: {
          promptKey: "lessons.extendToRemote.rightClickPillTask",
          hintKey: "lessons.extendToRemote.rightClickPillTaskHint",
          appear: ".context-menu",
        },
      },
      {
        id: "connect-host",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.extendToRemote.connectHostTitle",
        bodyKey: "lessons.extendToRemote.connectHostBody",
      },
      {
        id: "pick-remote-folder",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.extendToRemote.pickRemoteFolderTitle",
        bodyKey: "lessons.extendToRemote.pickRemoteFolderBody",
      },
      {
        id: "review-and-extend",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.extendToRemote.reviewAndExtendTitle",
        bodyKey: "lessons.extendToRemote.reviewAndExtendBody",
      },
    ],
  },
  {
    id: "compute-machines",
    category: "advanced",
    titleKey: "lessons.computeMachines.title",
    blurbKey: "lessons.computeMachines.blurb",
    steps: [
      {
        id: "why-machines",
        anchor: ".project-pills-region",
        placement: "top",
        titleKey: "lessons.computeMachines.whyMachinesTitle",
        bodyKey: "lessons.computeMachines.whyMachinesBody",
      },
      {
        id: "open-hub",
        anchor: ".project-pills-region",
        placement: "top",
        titleKey: "lessons.computeMachines.openHubTitle",
        bodyKey: "lessons.computeMachines.openHubBody",
        task: {
          promptKey: "lessons.computeMachines.openHubTask",
          hintKey: "lessons.computeMachines.openHubTaskHint",
          appear: ".context-menu",
        },
      },
      {
        id: "shared-vs-synced",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.computeMachines.sharedVsSyncedTitle",
        bodyKey: "lessons.computeMachines.sharedVsSyncedBody",
      },
      {
        id: "sync-and-pull",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.computeMachines.syncAndPullTitle",
        bodyKey: "lessons.computeMachines.syncAndPullBody",
      },
      {
        id: "global-machines",
        anchor: ".machines-indicator-btn",
        placement: "bottom",
        titleKey: "lessons.computeMachines.globalMachinesTitle",
        bodyKey: "lessons.computeMachines.globalMachinesBody",
      },
      {
        id: "run-on-host",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.computeMachines.runOnHostTitle",
        bodyKey: "lessons.computeMachines.runOnHostBody",
      },
    ],
  },
  {
    id: "persistent-sessions",
    category: "advanced",
    titleKey: "lessons.persistentSessions.title",
    blurbKey: "lessons.persistentSessions.blurb",
    steps: [
      {
        id: "why-sessions",
        anchor: ".project-pills-region",
        placement: "top",
        titleKey: "lessons.persistentSessions.whySessionsTitle",
        bodyKey: "lessons.persistentSessions.whySessionsBody",
      },
      {
        id: "which-tabs",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.persistentSessions.whichTabsTitle",
        bodyKey: "lessons.persistentSessions.whichTabsBody",
      },
      {
        id: "close-detaches",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.persistentSessions.closeDetachesTitle",
        bodyKey: "lessons.persistentSessions.closeDetachesBody",
      },
      {
        id: "sessions-view",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.persistentSessions.sessionsViewTitle",
        bodyKey: "lessons.persistentSessions.sessionsViewBody",
        task: {
          promptKey: "lessons.persistentSessions.sessionsViewTask",
          hintKey: "lessons.persistentSessions.sessionsViewTaskHint",
          appear: ".side-panel-orange-btn.active",
        },
      },
      {
        id: "kill-rename",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.persistentSessions.killRenameTitle",
        bodyKey: "lessons.persistentSessions.killRenameBody",
      },
    ],
  },
  {
    id: "hpc-pipeline",
    category: "advanced",
    titleKey: "lessons.hpcPipeline.title",
    blurbKey: "lessons.hpcPipeline.blurb",
    steps: [
      {
        id: "why-hpc",
        anchor: ".project-pills-region",
        placement: "top",
        titleKey: "lessons.hpcPipeline.whyHpcTitle",
        bodyKey: "lessons.hpcPipeline.whyHpcBody",
      },
      {
        id: "open-add-menu",
        anchor: '[data-hint-anchor="add-project"]',
        placement: "left",
        titleKey: "lessons.hpcPipeline.openAddMenuTitle",
        bodyKey: "lessons.hpcPipeline.openAddMenuBody",
        task: {
          promptKey: "lessons.hpcPipeline.openAddMenuTask",
          hintKey: "lessons.hpcPipeline.openAddMenuTaskHint",
          appear: ".project-switcher-add-menu",
        },
      },
      {
        id: "step-login",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.hpcPipeline.stepLoginTitle",
        bodyKey: "lessons.hpcPipeline.stepLoginBody",
      },
      {
        id: "step-project",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.hpcPipeline.stepProjectTitle",
        bodyKey: "lessons.hpcPipeline.stepProjectBody",
      },
      {
        id: "step-workspace",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.hpcPipeline.stepWorkspaceTitle",
        bodyKey: "lessons.hpcPipeline.stepWorkspaceBody",
      },
      {
        id: "step-data",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.hpcPipeline.stepDataTitle",
        bodyKey: "lessons.hpcPipeline.stepDataBody",
      },
      {
        id: "step-run-account",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.hpcPipeline.stepRunAccountTitle",
        bodyKey: "lessons.hpcPipeline.stepRunAccountBody",
      },
      {
        id: "step-run-submit",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.hpcPipeline.stepRunSubmitTitle",
        bodyKey: "lessons.hpcPipeline.stepRunSubmitBody",
      },
      {
        id: "step-watch",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.hpcPipeline.stepWatchTitle",
        bodyKey: "lessons.hpcPipeline.stepWatchBody",
      },
      {
        id: "without-wizard",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.hpcPipeline.withoutWizardTitle",
        bodyKey: "lessons.hpcPipeline.withoutWizardBody",
      },
    ],
  },
  {
    id: "mobile",
    category: "advanced",
    titleKey: "lessons.mobileLesson.title",
    blurbKey: "lessons.mobileLesson.blurb",
    steps: [
      {
        id: "what-it-is",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.mobileLesson.whatItIsTitle",
        bodyKey: "lessons.mobileLesson.whatItIsBody",
      },
      {
        id: "host",
        anchor: '[data-hint-anchor="settings"]',
        placement: "bottom",
        titleKey: "lessons.mobileLesson.hostTitle",
        bodyKey: "lessons.mobileLesson.hostBody",
        task: {
          promptKey: "lessons.mobileLesson.hostTask",
          hintKey: "lessons.mobileLesson.hostTaskHint",
          appear: ".settings-dialog",
        },
      },
      {
        id: "project-access",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.mobileLesson.projectAccessTitle",
        bodyKey: "lessons.mobileLesson.projectAccessBody",
      },
      {
        id: "pair",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.mobileLesson.pairTitle",
        bodyKey: "lessons.mobileLesson.pairBody",
      },
      {
        id: "limits",
        anchor: null,
        placement: "bottom",
        titleKey: "lessons.mobileLesson.limitsTitle",
        bodyKey: "lessons.mobileLesson.limitsBody",
      },
      {
        id: "revoke",
        anchor: ".mobile-indicator-btn",
        placement: "bottom",
        titleKey: "lessons.mobileLesson.revokeTitle",
        bodyKey: "lessons.mobileLesson.revokeBody",
      },
    ],
  },
];
