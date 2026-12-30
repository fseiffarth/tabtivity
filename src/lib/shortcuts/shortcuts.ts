/**
 * #62 / Group L — shared keyboard-shortcut model.
 *
 * One source of truth for the app's chords, every one of them rebindable.
 * Both `useKeyboard.ts` (which acts on them) and the settings panel (which lets
 * the user customise them) import from here, so the default table and the
 * matching logic never drift.
 *
 * A chord is a plain, serializable descriptor (`ChordDescriptor`) stored in
 * `settings.keyboard_shortcuts` keyed by action id; `{ key: "" }` is a chord
 * the user switched off (`UNBOUND`), and `{ key: "Super" }` a lone tap of the
 * Super key (`LONE_SUPER`, the panel toggle's Linux default).
 *
 * `STEERING_KEYS` (bottom) lists the rows the steering legend, cheat sheet and
 * lessons explain; the keys behind them are the rebindable steering bindings
 * in `steeringBindings.ts`.
 */
import { IS_MAC, PLATFORM } from "../platform";
import type { UntestedId } from "../untested";
import { desktopOwnsSuperKey } from "./superKey";
import { eventKey, isLoneModifier, normalizeKey } from "./keyNames";
export { eventKey, isLoneModifier, isTabKey, normalizeKey } from "./keyNames";
import { zoomChord, type ZoomChord } from "./zoomChord";
import { POPOUT_MAIN_ONLY } from "./steeringPopout";
import type { TranslationKey } from "../i18n";
import type { ReaderViewId } from "../agents/readerSteering";
import {
  steeringRowKeys,
  steeringSlotKeys,
  type SteeringAction,
  type SteeringKeyMap,
} from "./steeringBindings";

/** A serializable key chord. `key` is a `KeyboardEvent.key` value, normalized:
 *  single letters are lower-cased, named keys ("Tab", "Enter", "ArrowLeft")
 *  are kept verbatim. Modifier booleans default to false when absent. */
export interface ChordDescriptor {
  key: string;
  ctrl?: boolean;
  shift?: boolean;
  alt?: boolean;
  meta?: boolean;
  /** AltGr (the right Alt key), matched by `getModifierState("AltGraph")`.
   *  Its own flag because the OS reports it differently: Linux as neither
   *  Ctrl nor Alt, Windows as Ctrl+Alt — so an AltGr chord ignores both. */
  altGr?: boolean;
}

/** The project cycle's arrow chords: the default on macOS (no AltGr), an
 *  alias beside AltGr+Tab elsewhere. */
const PROJECT_CYCLE_ARROWS = {
  next: { key: "ArrowRight", alt: true, shift: true },
  back: { key: "ArrowLeft", alt: true, shift: true },
} satisfies Record<string, ChordDescriptor>;

/** Stable ids for each rebindable navigation action. */
export type ShortcutAction =
  | "toggleFullscreen"
  | "cycleProject"
  | "prevTab"
  | "nextTab"
  | "prevProjectTab"
  | "nextProjectTab"
  | "subwindowUp"
  | "subwindowDown"
  | "cycleTabs"
  | "hideSubwindow"
  | "toggleSubwindowFiles"
  | "closeSubwindow"
  | "closeTab"
  | "closeAllTabs"
  | "reopenClosedTab"
  | "steeringMode"
  | "cycleProjectBack"
  | "cycleBox"
  | "cycleBoxBack"
  | "leaveBox"
  | "shortcutHelp"
  | "commandPalette"
  | "searchTabs"
  | "quickOpen"
  | "rootConsole"
  | "projectShell"
  | "openAssistant"
  | "newShellTab"
  | "newMonitorTab"
  | AgentTabAction
  | "texUp"
  | "texBack"
  | "texCompile"
  | "osFullscreen"
  | "privacyCurtain"
  | "togglePanels"
  | "toggleSidePanel"
  | "exitFullscreen"
  | "zoomIn"
  | "zoomOut"
  | "zoomReset"
  | "terminalCopy"
  | "terminalPaste"
  | "terminalKeySelect"
  | "readerDictate"
  | "readerStopSpeaking"
  | "editorFind"
  | "editorReplace"
  | "editorFindNext"
  | "editorFindPrev"
  | "editorAutocomplete"
  | "editorUndo"
  | "editorRedo"
  | "editorSave"
  | "editorComment";

/** The agent-tab chords, one per slot of the + menu's numbered agents
 *  (`agentShortcutSlots`): slot 1 is the default agent, 2–9 the others. */
export const AGENT_TAB_ACTIONS = [
  "agentTab1",
  "agentTab2",
  "agentTab3",
  "agentTab4",
  "agentTab5",
  "agentTab6",
  "agentTab7",
  "agentTab8",
  "agentTab9",
] as const;
export type AgentTabAction = (typeof AGENT_TAB_ACTIONS)[number];

/** Section ids for the cheat-sheet/settings grouping (`SHORTCUT_GROUPS`). */
export type ShortcutGroup = "navigation" | "tabs" | "newTab" | "view" | "terminal" | "editor" | "steering" | "tex";

export interface ShortcutDef {
  action: ShortcutAction;
  /** i18n key for the row's description, resolved by the cheat sheet and the
   *  settings panel — the label itself lives in `lib/i18n` like every other
   *  user-facing string. */
  labelKey: TranslationKey;
  /** Which `SHORTCUT_GROUPS` section the action is listed under. */
  group: ShortcutGroup;
  /** The built-in default chord, used whenever the user hasn't rebound it. */
  default: ChordDescriptor;
  /** The pill's id in the untested register (`lib/untested`), which renders
   *  the shared `UntestedTag` beside the row in the settings panel; stamping
   *  that row `tested` retires the pill. */
  untested?: UntestedId;
  /** Where the action is listened for when that is narrower than the whole
   *  window: a focused terminal, or the text editor (the TeX workspace wraps
   *  one). Two actions of different contexts may share a chord. */
  context?: "terminal" | "editor";
  /** The action may be bound to a lone Super tap (`LONE_SUPER`) — captured
   *  on Linux only, where the key can be the focused window's at all. */
  loneSuper?: true;
}

/** The cheat sheet's section order + i18n titles — kept here beside the defs
 *  so a new action must pick its section where the table lives. */
export const SHORTCUT_GROUPS: { id: ShortcutGroup; labelKey: TranslationKey }[] = [
  { id: "navigation", labelKey: "shortcutHelp.group.navigation" },
  { id: "tabs", labelKey: "shortcutHelp.group.tabs" },
  { id: "newTab", labelKey: "shortcutHelp.group.newTab" },
  { id: "view", labelKey: "shortcutHelp.group.view" },
  { id: "terminal", labelKey: "shortcutHelp.group.terminal" },
  { id: "editor", labelKey: "shortcutHelp.group.editor" },
  { id: "steering", labelKey: "shortcutHelp.group.steering" },
  { id: "tex", labelKey: "shortcutHelp.group.tex" },
];

/**
 * The configurable action table, in display order. The defaults mirror the
 * historical hard-coded chords in `useKeyboard` so behaviour is unchanged when
 * `keyboard_shortcuts` is empty.
 */
export const SHORTCUT_DEFS: ShortcutDef[] = [
  {
    action: "toggleFullscreen",
    labelKey: "shortcut.toggleFullscreen",
    group: "tabs",
    default: { key: "Enter", ctrl: true },
  },
  // AltGr+Tab (right Alt): the left Alt+Tab is the desktop's window switcher,
  // and Ctrl+Tab / Ctrl+Shift+Tab are the project's own tab cycle (the
  // browser's chords). Alt+Shift+→ stays beside it (`actionChords`) for
  // keyboards without AltGr; macOS has none, so it is the default there.
  {
    action: "cycleProject",
    labelKey: "shortcut.cycleProject",
    group: "navigation",
    default: IS_MAC ? PROJECT_CYCLE_ARROWS.next : { key: "Tab", altGr: true },
    untested: "shortcut.projectCycleAltGr",
  },
  // Every tab of the project, across its subwindows (`stepOrderedTab`). Handed
  // over by a focused pane terminal like prevTab/nextTab (`terminalTabChord`).
  {
    action: "nextProjectTab",
    labelKey: "shortcut.nextProjectTab",
    group: "tabs",
    default: { key: "Tab", ctrl: true },
    untested: "shortcut.projectTabCycle",
  },
  {
    action: "prevProjectTab",
    labelKey: "shortcut.prevProjectTab",
    group: "tabs",
    default: { key: "Tab", ctrl: true, shift: true },
    untested: "shortcut.projectTabCycle",
  },
  // Ctrl+Shift, not plain Shift: a plain Shift+Arrow is an agent CLI's own
  // chord (Codex uses it for in-terminal selection/navigation), and a pane
  // terminal already hands prevTab/nextTab over via `terminalMayTakeChord` —
  // that handoff must not eat a chord the agent inside wants for itself.
  {
    action: "prevTab",
    labelKey: "shortcut.prevTab",
    group: "tabs",
    default: { key: "ArrowLeft", ctrl: true, shift: true },
    untested: "shortcut.prevTab",
  },
  {
    action: "nextTab",
    labelKey: "shortcut.nextTab",
    group: "tabs",
    default: { key: "ArrowRight", ctrl: true, shift: true },
    untested: "shortcut.nextTab",
  },
  {
    action: "subwindowUp",
    labelKey: "shortcut.subwindowUp",
    group: "navigation",
    default: { key: "ArrowUp", ctrl: true, shift: true },
  },
  {
    action: "subwindowDown",
    labelKey: "shortcut.subwindowDown",
    group: "navigation",
    default: { key: "ArrowDown", ctrl: true, shift: true },
  },
  {
    action: "cycleTabs",
    labelKey: "shortcut.cycleTabs",
    group: "tabs",
    default: { key: "Tab", shift: true },
  },
  {
    action: "hideSubwindow",
    labelKey: "shortcut.hideSubwindow",
    group: "tabs",
    default: { key: "h", ctrl: true, shift: true },
  },
  {
    action: "toggleSubwindowFiles",
    labelKey: "shortcut.toggleSubwindowFiles",
    group: "tabs",
    default: { key: "f", shift: true },
  },
  {
    action: "closeSubwindow",
    labelKey: "shortcut.closeSubwindow",
    group: "tabs",
    default: { key: "w", ctrl: true, shift: true },
  },
  {
    action: "closeTab",
    labelKey: "shortcut.closeTab",
    group: "tabs",
    default: { key: "w", ctrl: true },
  },
  {
    action: "closeAllTabs",
    labelKey: "shortcut.closeAllTabs",
    group: "tabs",
    default: { key: "w", ctrl: true, shift: true, alt: true },
  },
  // The browser's chord for the same act. Agent tabs only: they are the ones
  // whose closing loses something a restart would have brought back.
  {
    action: "reopenClosedTab",
    labelKey: "shortcut.reopenClosedTab",
    group: "tabs",
    default: { key: "t", ctrl: true, shift: true },
    untested: "shortcut.reopenClosedTab",
  },
  // Keyboard steering mode (part 1 of the keyboard-only steering system). The
  // chord toggles the mode; the keys INSIDE it are the steering bindings (`steeringBindings.ts`).
  // Shift+Space: one hand, collides with no default above, and terminals send
  // it as a plain space anyway. It types text, so `useKeyboard` ignores it in
  // the middle of a typing burst (a Shift still held from a capital).
  {
    action: "steeringMode",
    labelKey: "shortcut.steeringMode",
    group: "steering",
    default: { key: " ", shift: true },
    untested: "shortcut.steeringMode",
  },
  // Backward twin of cycleProject; its arrow alias is Alt (not Ctrl) to stay
  // clear of prevTab's Ctrl+Shift+← default.
  {
    action: "cycleProjectBack",
    labelKey: "shortcut.cycleProjectBack",
    group: "navigation",
    default: IS_MAC ? PROJECT_CYCLE_ARROWS.back : { key: "Tab", altGr: true, shift: true },
    untested: "shortcut.cycleProjectBack",
  },
  // The boxes' twin of the project cycle: walk the box pills in the leading
  // segment (their row order) and open the next / previous box. Ctrl+Shift+
  // PageUp/Down is what tabbed terminals use to MOVE a tab, which an xterm.js
  // terminal in Tabtivity has no use for, and it is no editor chord either.
  {
    action: "cycleBox",
    labelKey: "shortcut.cycleBox",
    group: "navigation",
    default: { key: "PageDown", ctrl: true, shift: true },
    untested: "boxCycle.returnStop",
  },
  {
    action: "cycleBoxBack",
    labelKey: "shortcut.cycleBoxBack",
    group: "navigation",
    default: { key: "PageUp", ctrl: true, shift: true },
    untested: "boxCycle.returnStop",
  },
  // Back out of a box to All projects, the way a file manager or browser goes
  // back (`boxSlice.leaveBox`). Alt+← is the platform Back key on Linux and
  // Windows; the mouse's Back button and the BrowserBack key do the same
  // (`useKeyboard`). Only inside a box, and never from a text field or a
  // terminal (readline's word-back) or a view that took it first (the PDF
  // viewer's link back).
  {
    action: "leaveBox",
    labelKey: "shortcut.leaveBox",
    group: "navigation",
    default: { key: "ArrowLeft", alt: true },
    untested: "boxChip.backGesture",
  },
  {
    action: "shortcutHelp",
    labelKey: "shortcut.shortcutHelp",
    group: "steering",
    default: { key: "F1" },
    untested: "shortcut.shortcutHelp",
  },
  // The command palette listens for its own chord (`layout/CommandPalette`), in
  // the popouts too, and yields to a focused field or terminal: Ctrl+K is the
  // shell's kill-line and the prompt field's make-link.
  {
    action: "commandPalette",
    labelKey: "shortcut.commandPalette",
    group: "navigation",
    default: { key: "k", ctrl: true },
    untested: "desktop.palette",
  },
  // The tab search: the palette on its `@` filter. Unlike the palette's own
  // chord it is taken in the steering capture handler (`useSteering`), so it
  // works from a focused terminal and in a popout. Ctrl+Shift+A is no terminal
  // or editor chord here (readline's line start is plain Ctrl+A).
  {
    action: "searchTabs",
    labelKey: "shortcut.searchTabs",
    group: "navigation",
    default: { key: "a", ctrl: true, shift: true },
    untested: "palette.tabSearch",
  },
  // Quick open: the palette on its `#` file filter. Taken where the tab search
  // is (`useSteering`), from a focused terminal and in a popout too. Plain
  // Ctrl+P prints (`hooks/usePrintChord`); Shift is the old chord's neighbour.
  {
    action: "quickOpen",
    labelKey: "shortcut.quickOpen",
    group: "navigation",
    default: { key: "p", ctrl: true, shift: true },
    untested: "palette.quickOpenChord",
  },
  // The root console (`layout/RootOverlay`): the cross-project management
  // overlay that replaced switching to the root scope. Handled in the same
  // capture-phase listener as the steering chord, for the same reason — it has
  // to work FROM a focused terminal, which is where the hands are. Ctrl+Shift+R
  // is no terminal chord (readline's reverse search is plain Ctrl+R) and the
  // handler's preventDefault keeps WebKit's hard-reload off it.
  {
    action: "rootConsole",
    labelKey: "shortcut.rootConsole",
    group: "navigation",
    default: { key: "r", ctrl: true, shift: true },
    untested: "shortcut.rootConsole",
  },
  // The root console again, with a shell at the active project's root
  // (`openProjectShellInRootConsole`). Same capture-phase handler, same
  // reason. Ctrl+Shift+S is no terminal chord; the editors' Ctrl+S save
  // matches it too, and loses it here (plain Ctrl+S still saves).
  {
    action: "projectShell",
    labelKey: "shortcut.projectShell",
    group: "navigation",
    default: { key: "s", ctrl: true, shift: true },
    untested: "shortcut.projectShell",
  },
  // Tabby (`components/assistant/AssistantView`): toggles the cockpit
  // window on its view (`toggleAssistant`), as Ctrl+Shift+R does on Root. Same
  // capture-phase handler, from a focused terminal too. Ctrl+Shift+Y is no terminal chord (readline's yank is plain
  // Ctrl+Y) and no default elsewhere (`editorRedo` is plain Ctrl+Y).
  {
    action: "openAssistant",
    labelKey: "shortcut.openAssistant",
    group: "navigation",
    default: { key: "y", ctrl: true, shift: true },
    untested: "shortcut.openAssistant",
  },
  // New tabs in the focused pane of the main window, taken focus and all
  // (`lib/shortcuts/newTabChord`): the + menu's Shell and System Monitor rows,
  // and its agents by number. Same capture-phase handler as the two above, so
  // they work from a focused terminal. Ctrl+Shift+N and +M are no terminal or
  // editor chord here; Ctrl+1–9 shadows only the legacy control codes some
  // terminals put on Ctrl+2–8, and is matched by physical key (`chordMatches`)
  // so it works on layouts whose digit row types symbols. While a mail /
  // calendar / to-do overlay is in front, Ctrl+1–9 dock that slot's root agent
  // in the overlay rather than open a tab hidden under it
  // (`requestOverlayAgent`).
  {
    action: "newShellTab",
    labelKey: "shortcut.newShellTab",
    group: "newTab",
    default: { key: "n", ctrl: true, shift: true },
    untested: "shortcut.newTabChords",
  },
  {
    action: "newMonitorTab",
    labelKey: "shortcut.newMonitorTab",
    group: "newTab",
    default: { key: "m", ctrl: true, shift: true },
    untested: "shortcut.newTabChords",
  },
  ...AGENT_TAB_ACTIONS.map((action, i): ShortcutDef => ({
    action,
    labelKey: `shortcut.${action}`,
    group: "newTab",
    default: { key: String(i + 1), ctrl: true },
    untested: "shortcut.newTabChords",
  })),
  // The window and view keys. These used to be fixed; they are matched before
  // `useKeyboard`'s editable-target guard, so they work from a focused
  // terminal too. The panel toggle's default depends on the desktop (a getter:
  // the desktop is a backend answer that arrives after module load, see
  // `livePanelToggleKey`). The zoom defaults match layout-tolerantly
  // (`zoomFor`) until the user rebinds them.
  {
    action: "osFullscreen",
    labelKey: "fixedKeys.osFullscreen.label",
    group: "view",
    default: { key: "F11" },
    untested: "fixedKeys.osFullscreen.label",
  },
  {
    action: "togglePanels",
    labelKey: "fixedKeys.panels.label",
    group: "view",
    get default(): ChordDescriptor {
      return { key: livePanelToggleKey() };
    },
    loneSuper: true,
  },
  // The side bar, VS Code's Ctrl+B / ⌘B (`ctrl` reads as ⌘ on macOS). Resolved
  // behind `useKeyboard`'s editable-target guard, so a terminal, input or editor
  // keeps Ctrl+B (tmux prefix, readline, bold); Alt+1 is the terminal-safe alias.
  {
    action: "toggleSidePanel",
    labelKey: "shortcut.toggleSidePanel",
    group: "view",
    default: { key: "b", ctrl: true },
    untested: "shortcut.toggleSidePanel",
  },
  {
    action: "exitFullscreen",
    labelKey: "fixedKeys.exitFullscreen.label",
    group: "view",
    default: { key: "Escape" },
  },
  {
    action: "zoomIn",
    labelKey: "shortcut.zoomIn",
    group: "view",
    default: { key: "+", ctrl: true },
  },
  {
    action: "zoomOut",
    labelKey: "shortcut.zoomOut",
    group: "view",
    default: { key: "-", ctrl: true },
  },
  {
    action: "zoomReset",
    labelKey: "shortcut.zoomReset",
    group: "view",
    default: { key: "0", ctrl: true },
  },
  // The privacy curtain (`components/layout/PrivacyCurtain`): covers every
  // app window; pressed again in a covered window, shows that one.
  {
    action: "privacyCurtain",
    labelKey: "shortcut.privacyCurtain",
    group: "view",
    default: { key: "h", ctrl: true, shift: true, alt: true },
    untested: "shortcut.privacyCurtain",
  },
  // A terminal's own keys (`TerminalView`): copy the selection, paste, and
  // keyboard select. Not `useKeyboard`'s — only a focused terminal answers
  // them. At their defaults they match by physical key (`terminalChordFor`),
  // as they always did, so a non-Latin layout still reaches them.
  {
    action: "terminalCopy",
    labelKey: "shortcut.terminalCopy",
    group: "terminal",
    context: "terminal",
    default: { key: "c", ctrl: true, shift: true },
  },
  {
    action: "terminalPaste",
    labelKey: "shortcut.terminalPaste",
    group: "terminal",
    context: "terminal",
    default: { key: "v", ctrl: true, shift: true },
  },
  {
    action: "terminalKeySelect",
    labelKey: "shortcut.terminalKeySelect",
    group: "terminal",
    context: "terminal",
    default: { key: "x", ctrl: true, shift: true },
  },
  // The Chat's mic (`ReaderComposer`, docs/desktop_voice_plan.md step 3),
  // answered while its text box has focus. Ctrl+Shift+D: no terminal or
  // editor default, and D for dictate.
  {
    action: "readerDictate",
    labelKey: "shortcut.readerDictate",
    group: "terminal",
    context: "terminal",
    default: { key: "d", ctrl: true, shift: true },
    untested: "terminal.reader.voice.dictate",
  },
  // The Chat's stop key (step 4): the voice reading an answer stops (never
  // the agent's turn), and a hands-free send window is cancelled.
  // Ctrl+Shift+Q: no terminal or editor default, and Q for quiet.
  {
    action: "readerStopSpeaking",
    labelKey: "shortcut.readerStopSpeaking",
    group: "terminal",
    context: "terminal",
    default: { key: "q", ctrl: true, shift: true },
    untested: "terminal.reader.voice.readAloud",
  },
  // The text editor's own keys (`FileViewerPane`), answered only while it has
  // focus. Redo also answers Ctrl+Shift+Z while at its default
  // (`actionChords`).
  ...(
    [
      ["editorFind", { key: "f", ctrl: true }],
      ["editorReplace", { key: "r", ctrl: true }],
      ["editorFindNext", { key: "F3" }],
      ["editorFindPrev", { key: "F3", shift: true }],
      ["editorAutocomplete", { key: " ", ctrl: true }],
      ["editorUndo", { key: "z", ctrl: true }],
      ["editorRedo", { key: "y", ctrl: true }],
      ["editorSave", { key: "s", ctrl: true }],
      ["editorComment", { key: "c", ctrl: true, shift: true }],
    ] as const
  ).map(
    ([action, chord]): ShortcutDef => ({
      action,
      labelKey: `shortcut.${action}`,
      group: "editor",
      context: "editor",
      default: chord,
    }),
  ),
  // The TeX workspace's two navigation steps (#tex-structure-up). Unlike every
  // chord above these are NOT handled by `useKeyboard`: they only mean anything
  // inside a workspace tab, so the workspace itself listens — on its own root
  // element, which is what scopes them to "the TeX viewer has focus" and lets
  // them work from the editor's textarea, where the global hook's editable-
  // target guard would drop them. Alt+Shift+Arrow collides with no default
  // here (Ctrl+Shift+Arrow is now subwindowUp/subwindowDown's), and the
  // workspace consumes the chord (preventDefault) so the textarea's own
  // paragraph-selection never runs.
  {
    action: "texUp",
    labelKey: "shortcut.texUp",
    group: "tex",
    context: "editor",
    default: { key: "ArrowUp", alt: true, shift: true },
    untested: "shortcut.texUp",
  },
  {
    action: "texBack",
    labelKey: "shortcut.texBack",
    group: "tex",
    context: "editor",
    default: { key: "ArrowDown", alt: true, shift: true },
    untested: "shortcut.texBack",
  },
  // The build itself. Listened for the same way as the two navigation steps
  // above — on the TeX pane's own root, not in `useKeyboard` — because a
  // compile is asked for from inside the editor's textarea, exactly where the
  // global hook's editable-target guard drops a chord. Ctrl+Shift+B is VS
  // Code's "run build task" and collides with nothing else in this table.
  {
    action: "texCompile",
    labelKey: "shortcut.texCompile",
    group: "tex",
    context: "editor",
    default: { key: "b", ctrl: true, shift: true },
    untested: "shortcut.texCompile",
  },
];

/**
 * Build a `ChordDescriptor` from a real `KeyboardEvent`. Returns `null` for a
 * lone-modifier keypress (caller should keep waiting for a real key). Used by
 * the settings panel's capture input.
 */
export function chordFromEvent(e: KeyboardEvent): ChordDescriptor | null {
  if (isLoneModifier(e.key)) return null;
  // ⌥ + a letter on a Mac: store the letter, not the character Option typed.
  const optionLetter = IS_MAC && e.altKey && /^Key[A-Z]$/.test(e.code) ? e.code.slice(3).toLowerCase() : null;
  const chord: ChordDescriptor = { key: optionLetter ?? normalizeKey(eventKey(e)) };
  // AltGr: Windows adds Ctrl+Alt to it, which `chordMatches` ignores for an
  // AltGr chord — so they are not stored either.
  if (e.getModifierState?.("AltGraph")) {
    chord.altGr = true;
    if (e.shiftKey) chord.shift = true;
    return chord;
  }
  if (e.ctrlKey) chord.ctrl = true;
  if (e.shiftKey) chord.shift = true;
  if (e.altKey) chord.alt = true;
  if (e.metaKey) chord.meta = true;
  return chord;
}

/**
 * True when `e` matches `chord` (key normalized).
 *
 * Primary-modifier handling (macOS): the platform-primary modifier is Cmd
 * (metaKey) on macOS and Ctrl elsewhere. The default chord table encodes the
 * primary modifier as `ctrl` (its historical Linux/Windows shape). Rather than
 * fork the whole table, on macOS we treat a chord's primary-modifier
 * requirement — whether it was stored as `ctrl` (a default) or `meta` (a mac
 * user's captured rebind) — as satisfied by EITHER Cmd or Ctrl. So both Cmd+W
 * and Ctrl+W fire on a mac, while a plain key still rejects a stray Cmd press.
 * This collapses ⌘/⌃ into one "primary" on macOS (you can't bind a mac-only
 * Control-vs-Command distinction) — the deliberate, low-risk trade-off the task
 * calls for. Off macOS, modifiers are matched exactly as before.
 */
export function chordMatches(chord: ChordDescriptor, e: ChordKeyEvent): boolean {
  if (!chord.key || chord.key === LONE_SUPER.key) return false;
  if (normalizeKey(eventKey(e)) !== normalizeKey(chord.key) && !isDigitKeyOf(chord.key, e) && !isOptionLetterOf(chord.key, e)) {
    return false;
  }
  if (e.shiftKey !== !!chord.shift) return false;
  // AltGr chords: only Shift besides AltGr counts (see `ChordDescriptor.altGr`).
  if (chord.altGr) return !!e.getModifierState?.("AltGraph");
  if (e.altKey !== !!chord.alt) return false;
  if (IS_MAC) {
    const wantsPrimary = !!chord.ctrl || !!chord.meta;
    const hasPrimary = e.ctrlKey || e.metaKey;
    return wantsPrimary === hasPrimary;
  }
  return e.ctrlKey === !!chord.ctrl && e.metaKey === !!chord.meta;
}

/** A digit chord also matches by physical key: AZERTY types `&` on the key
 *  US calls `1`, and Shift turns every digit into a symbol, so `e.key` alone
 *  would make Ctrl+1 unreachable there. */
function isDigitKeyOf(key: string, e: ChordKeyEvent): boolean {
  return /^[0-9]$/.test(key) && (e.code === `Digit${key}` || e.code === `Numpad${key}`);
}

/** macOS Option turns a letter into another character (⌥Q types "œ", ⌥⇧W
 *  "„"), so an Alt+letter chord would never see its letter in `e.key` there:
 *  with Option held on a Mac a letter chord matches by physical key (2442x). */
export function isOptionLetterOf(key: string, e: ChordKeyEvent, mac: boolean = IS_MAC): boolean {
  return mac && e.altKey && /^[a-z]$/.test(normalizeKey(key)) && e.code === `Key${key.toUpperCase()}`;
}

/** The fields a chord match reads — a DOM event or a React one both fit. */
export type ChordKeyEvent = Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey"> &
  Partial<Pick<KeyboardEvent, "getModifierState">>;

/** A chord the user switched off: its empty key matches nothing. Stored as a
 *  chord (not `null`) so the backend's typed map still reads it. */
export const UNBOUND: ChordDescriptor = { key: "" };

/** A lone tap of the Super key — no keydown ever matches it; `useKeyboard`
 *  fires it on the key's release when no other key joined the press. */
export const LONE_SUPER: ChordDescriptor = { key: "Super" };

export function isUnbound(chord: ChordDescriptor): boolean {
  return !chord.key;
}

export function isLoneSuper(chord: ChordDescriptor): boolean {
  return chord.key === LONE_SUPER.key && !chord.ctrl && !chord.shift && !chord.alt && !chord.meta;
}

/** Human-readable label for a chord, e.g. "Shift+Ctrl+Tab" — or native mac
 *  glyphs ("⇧⌘Tab") on macOS. On macOS the primary modifier (stored as `ctrl`)
 *  and `meta`/Super both render as ⌘ (deduped), matching what a mac user
 *  actually presses; off macOS the textual labels are unchanged. */
export function chordLabel(chord: ChordDescriptor): string {
  if (isUnbound(chord)) return "—";
  if (IS_MAC) {
    const parts: string[] = [];
    if (chord.altGr) parts.push("AltGr+");
    if (chord.alt) parts.push("⌥"); // Option
    if (chord.shift) parts.push("⇧"); // Shift
    if (chord.ctrl || chord.meta) parts.push("⌘"); // primary modifier / Super
    parts.push(prettyKey(chord.key));
    return parts.join(""); // mac convention concatenates the glyphs
  }
  const parts: string[] = [];
  if (chord.ctrl) parts.push("Ctrl");
  if (chord.altGr) parts.push("AltGr");
  if (chord.shift) parts.push("Shift");
  if (chord.alt) parts.push("Alt");
  if (chord.meta) parts.push("Super");
  parts.push(prettyKey(chord.key));
  return parts.join("+");
}

function prettyKey(key: string): string {
  const map: Record<string, string> = {
    ArrowLeft: "←",
    ArrowRight: "→",
    ArrowUp: "↑",
    ArrowDown: "↓",
    " ": "Space",
  };
  if (map[key]) return map[key];
  return key.length === 1 ? key.toUpperCase() : key;
}

/** The primary modifier as prose names it — "⌘" on macOS, "Ctrl" elsewhere —
 *  for the mouse-modifier copy ("{modifier}+click opens …") that `chordLabel`
 *  cannot render because no key chord is involved. Tooltips naming a key chord
 *  go through `useChordHint` instead, so a rebinding shows up there. */
export function modifierLabel(): string {
  return IS_MAC ? "⌘" : "Ctrl";
}

/** Prose that names the primary modifier the way Linux and Windows print it
 *  ("Ctrl+click", German "Strg+C"), shown as a Mac user presses it (2442x):
 *  on macOS each standalone "Ctrl"/"Strg" becomes "⌘", the key `chordMatches`
 *  takes for it there, and "F11" (Show Desktop on a Mac) becomes "⌃⌘F", its
 *  fullscreen chord. Unchanged elsewhere. For fixed copy that cannot go
 *  through `chordLabel`; a rebindable chord should use `useChordHint`. */
export function forPlatformKeys(text: string, mac: boolean = IS_MAC): string {
  return mac ? text.replace(/\b(?:Ctrl|Strg)\b/g, "⌘").replace(/\bF11\b/g, "⌃⌘F") : text;
}

/** The default project-cycle chords as prose names them ({cycle} /
 *  {cycleBack}): AltGr+Tab off macOS, the Alt+Shift arrows on it. */
export function projectCycleLabels(): { cycle: string; cycleBack: string } {
  return {
    cycle: chordLabel(resolveChord("cycleProject", undefined)),
    cycleBack: chordLabel(resolveChord("cycleProjectBack", undefined)),
  };
}

/** The stored shortcut map (action id → chord). Partial: any unset action
 *  falls back to its default. Mirrors `Settings["keyboard_shortcuts"]`. */
export type ShortcutMap = Partial<Record<ShortcutAction, ChordDescriptor>>;

/**
 * Resolve the effective chord for an action: the user override if present,
 * otherwise the built-in default. Central so `useKeyboard` and the panel agree.
 */
export function resolveChord(
  action: ShortcutAction,
  overrides: ShortcutMap | undefined | null,
): ChordDescriptor {
  const custom = overrides?.[action];
  if (custom) return custom;
  return SHORTCUT_DEFS.find((d) => d.action === action)!.default;
}

/**
 * Every chord an action answers to: its resolved chord, plus the aliases a
 * default has always carried — F9 beside the panel toggle's lone-Super default
 * (F9 works on every desktop, the lone Super only on some), Ctrl+Shift+Z
 * beside redo's Ctrl+Y, the BrowserBack key beside leaveBox's Alt+←. A rebind
 * replaces the lot.
 */
export function actionChords(
  action: ShortcutAction,
  overrides: ShortcutMap | undefined | null,
): ChordDescriptor[] {
  const chord = resolveChord(action, overrides);
  if (overrides?.[action]) return [chord];
  if (action === "togglePanels" && isLoneSuper(chord)) return [chord, { key: "F9" }];
  if (action === "toggleSidePanel" && !IS_MAC) return [chord, { key: "1", alt: true }];
  if (action === "editorRedo") return [chord, { key: "z", ctrl: true, shift: true }];
  if (action === "leaveBox") return [chord, { key: "BrowserBack" }];
  if (action === "cycleProject" && chord.altGr) return [chord, PROJECT_CYCLE_ARROWS.next];
  if (action === "cycleProjectBack" && chord.altGr) return [chord, PROJECT_CYCLE_ARROWS.back];
  return [chord];
}

/** Whether a keydown triggers `action` — `chordMatches` over `actionChords`. */
export function actionMatches(
  action: ShortcutAction,
  overrides: ShortcutMap | undefined | null,
  e: ChordKeyEvent,
): boolean {
  return actionChords(action, overrides).some((c) => chordMatches(c, e));
}

/** True when two chords are the same effective keystroke: key normalized via
 *  `normalizeKey`, modifier booleans coerced with `!!` so an absent flag
 *  equals an explicit `false`. */
export function chordsEqual(a: ChordDescriptor, b: ChordDescriptor): boolean {
  return (
    normalizeKey(a.key) === normalizeKey(b.key) &&
    !!a.ctrl === !!b.ctrl &&
    !!a.shift === !!b.shift &&
    !!a.alt === !!b.alt &&
    !!a.meta === !!b.meta &&
    !!a.altGr === !!b.altGr
  );
}

/**
 * Which actions collide: every action whose *effective* chord (override or
 * default, via `resolveChord`) equals another action's, mapped to the actions
 * sharing its chord. Both sides of a collision get an entry so the settings
 * panel can warn on each row; an action with a unique chord is absent. Pure so
 * the panel stays thin and so a unit test can guard the pristine default table
 * (no two defaults may ever collide).
 */
export function findConflicts(
  overrides: ShortcutMap | undefined | null,
): Map<ShortcutAction, ShortcutAction[]> {
  const out = new Map<ShortcutAction, ShortcutAction[]>();
  for (let i = 0; i < SHORTCUT_DEFS.length; i++) {
    for (let j = i + 1; j < SHORTCUT_DEFS.length; j++) {
      const a = SHORTCUT_DEFS[i].action;
      const b = SHORTCUT_DEFS[j].action;
      // A terminal key and an editor key never meet: one focus or the other.
      const ca = SHORTCUT_DEFS[i].context;
      const cb = SHORTCUT_DEFS[j].context;
      if (ca && cb && ca !== cb) continue;
      const bChords = actionChords(b, overrides);
      const clash = actionChords(a, overrides).some(
        (c) => !isUnbound(c) && bChords.some((d) => chordsEqual(c, d)),
      );
      if (!clash) continue;
      out.set(a, [...(out.get(a) ?? []), b]);
      out.set(b, [...(out.get(b) ?? []), a]);
    }
  }
  return out;
}

const TERMINAL_ACTIONS: [ShortcutAction, string][] = [
  ["terminalCopy", "KeyC"],
  ["terminalPaste", "KeyV"],
  ["terminalKeySelect", "KeyX"],
];

/** Which terminal key a keydown is, if any (see the `terminal` group). A
 *  default matches Ctrl+Shift on the physical key; a rebind as any chord. */
export function terminalChordFor(
  e: ChordKeyEvent,
  overrides: ShortcutMap | undefined | null,
): "terminalCopy" | "terminalPaste" | "terminalKeySelect" | null {
  for (const [action, code] of TERMINAL_ACTIONS) {
    const custom = overrides?.[action];
    const hit = custom ? chordMatches(custom, e) : e.ctrlKey && e.shiftKey && e.code === code;
    if (hit) return action as "terminalCopy" | "terminalPaste" | "terminalKeySelect";
  }
  return null;
}

const ZOOM_ACTIONS: [ShortcutAction, ZoomChord][] = [
  ["zoomIn", "in"],
  ["zoomOut", "out"],
  ["zoomReset", "reset"],
];

/**
 * Which zoom step a keydown asks for, if any — the window zoom, an agent
 * pane's font and the editor's text size all read it. A default zoom chord
 * matches the way it always did (`zoomChord`: typed key first, US position as
 * fallback, so German `+`/`-` work); a rebound one matches as any chord does.
 */
export function zoomFor(e: ChordKeyEvent, overrides: ShortcutMap | undefined | null): ZoomChord | null {
  for (const [action, kind] of ZOOM_ACTIONS) {
    const custom = overrides?.[action];
    if (custom ? chordMatches(custom, e) : zoomChord(e) === kind) return kind;
  }
  return null;
}

/** The levels of steering mode (`stores/keyboardSteering`'s `SteeringLevel`,
 *  restated so this table stays free of store imports). */
export type SteeringContext = "projects" | "panes" | "tabs" | "scroll" | "region";

export const STEERING_CONTEXTS: { id: SteeringContext; labelKey: TranslationKey }[] = [
  { id: "projects", labelKey: "steering.level.projects" },
  { id: "panes", labelKey: "steering.level.panes" },
  { id: "tabs", labelKey: "steering.level.tabs" },
  { id: "scroll", labelKey: "steering.level.scrollAny" },
  { id: "region", labelKey: "steering.level.region" },
];

/**
 * When a key is listed beyond its levels:
 *   stepsPanes — the panes level with two or more subwindows (←/→ walk them)
 *   stepsTabs  — the tabs level, or the panes level with one subwindow, where
 *                ←/→ step its tabs instead (Tab steps them on both levels)
 *   tabsMultiPane — the tabs level with two or more subwindows (Shift+←/→
 *                walk them, ↑ goes to them)
 *   upToProjects — where ↑ climbs to the projects: the panes level, or the
 *                tabs level with one subwindow
 *   sideRegion — the region cursor is in the side panel (←/→ along a row or
 *                folder, 1–9 switch its view, and its opening key leaves it as
 *                Back does)
 *   settingsRegion — the region cursor is in the settings dialog (←/→ step
 *                its pages)
 *   headerRegion — the region cursor is on the top bar (←/→ walk it, ↓ drops
 *                a button's menu)
 *   chromeRegion — the region cursor is on the root window's bar (the same
 *                keys; ↑ goes on up to the projects)
 *   upToChrome — where ↑ climbs to the root window's bar: the panes level, or
 *                the tabs level with one subwindow, while the Root view is up
 *   overlayRegion — the region cursor is in a dialog or menu on top (←/→
 *                along a row)
 *   walkRegion — a region whose ↑/↓ walk the cursor (all but the top bar)
 *   tabCard    — a card floats over the active tab's terminal (Undo clear, a
 *                sign-in link, an update notice)
 *   subagents  — the active agent tab's Chat lists subagents, or shows one
 *   mail / calendar / todo — that header app is switched on
 *   agentPrompt — the active tab is an agent (the prompt box sends to it)
 *   queue      — the active agent tab's Chat shows prompts still queued
 *   intoTerminal — where ←/→ step tabs, and the active tab is a terminal
 *                ↓ can scroll (the scroll level)
 *   intoDocument — the same for a tab whose document scrolls
 *   scrolls    — the active tab is a terminal or a document that scrolls
 *   inTerminal / inDocument — the scroll level is in a terminal / a document
 *                (inTerminal is also the Chat view; a shown Diffs / Files view
 *                is neither)
 *   readerViews — the active tab has a Reader view strip (the cycle key acts)
 *   inChanges / inFiles — the scroll level is in the Reader's Diffs / Files
 *   intoReader — where ←/→ step tabs, and the tab's Reader shows Diffs / Files
 *                (↓ goes inside that view)
 *   popouts    — the active scope has a subwindow popped out into its own
 *                window (J raises it)
 *   question / noQuestion — the active tab asks (a dialog on its screen, or
 *                its turn waits on a decision): the digits answer it
 *                (`steeringAnswer`) instead of opening agent N
 *   jumpBack   — a status jump left a tab Back can return to
 *   upToTitleBar — where ↑ climbs to a popout's title bar: the panes level, or
 *                the tabs level with one subwindow, in a popout window
 *   titleBarRegion — the region cursor is on a popout's title bar (←/→ walk
 *                it, ↓ back down to its tabs; ↑ stops there)
 *   inPopout   — steering runs in a popout window (the Main window key)
 * In a popout `chromeRegion` is false: its chrome is the title bar.
 */
export type SteeringCondition =
  | "stepsPanes"
  | "stepsTabs"
  | "tabsMultiPane"
  | "upToProjects"
  | "upToChrome"
  | "upToTitleBar"
  | "titleBarRegion"
  | "inPopout"
  | "sideRegion"
  | "settingsRegion"
  | "headerRegion"
  | "chromeRegion"
  | "overlayRegion"
  | "steeringConfirm"
  | "cockpitRegion"
  | "cockpitRoster"
  | "notCockpitRoster"
  | "walkRegion"
  | "tabCard"
  | "subagents"
  | "mail"
  | "calendar"
  | "todo"
  | "agentPrompt"
  | "queue"
  | "intoTerminal"
  | "intoDocument"
  | "scrolls"
  | "inTerminal"
  | "inDocument"
  | "readerViews"
  | "inChanges"
  | "inFiles"
  | "intoReader"
  | "popouts"
  | "question"
  | "noQuestion"
  | "jumpBack";

/** One row of the steering legend / cheat sheet: the steering actions it
 *  explains (their keys render through `steeringRowLabel`, so a rebind shows
 *  everywhere), plus the short legend label and the longer description. */
export interface SteeringKeyDef {
  /** The actions whose keys the row shows. */
  actions: readonly SteeringAction[];
  /** A direction pair (←/→, ↑/↓): shown column-wise, "S F / ← →". */
  pair?: true;
  /** The keys act with Shift held: shown "Shift+S F / ← →". */
  shift?: true;
  /** The row is the nine number slots (`steeringSlotKeys`, "1–9"). */
  slots?: true;
  labelKey: TranslationKey;
  descKey: TranslationKey;
  /** The levels whose legend lists the key. */
  levels: readonly SteeringContext[];
  when?: SteeringCondition;
  /** The legend shows the key family as one "1–N CLIs" entry, N being the
   *  agents the focused pane's 1–9 open (`newTabSlotLabels`). */
  agentSlots?: true;
  /** A status jump: the legend lists it, with its count, only while some tab
   *  is in that state (`lib/shortcuts/statusJump`). */
  status?: "decision" | "working" | "done";
  /** The legend box the row sits in (`STEERING_GROUPS`). */
  group: SteeringGroup;
}

/** What a steering key is for — the legend's boxes. `main`: in a popout, the
 *  keys whose target is only in the main window (they hand over, `steeringPopout`). */
export type SteeringGroup = "move" | "new" | "act" | "agent" | "status" | "open" | "mode" | "main";

/**
 * The legend's boxes, in display order. Each wears one of the code viewer's
 * syntax-token classes (`.tok-*`, `styles/viewers.css`), so every theme colours
 * the groups with its own editor palette and no theme needs legend rules.
 */
export const STEERING_GROUPS: { id: SteeringGroup; labelKey: TranslationKey; tok: string }[] = [
  { id: "move", labelKey: "steering.group.move", tok: "tok-func" },
  { id: "new", labelKey: "steering.group.new", tok: "tok-string" },
  { id: "act", labelKey: "steering.group.act", tok: "tok-type" },
  { id: "agent", labelKey: "steering.group.agent", tok: "tok-keyword" },
  { id: "status", labelKey: "steering.group.status", tok: "tok-num" },
  { id: "open", labelKey: "steering.group.open", tok: "tok-tag" },
  { id: "mode", labelKey: "steering.group.mode", tok: "tok-comment" },
  { id: "main", labelKey: "steeringKeys.section.mainWindow", tok: "tok-tag" },
];

/** What the legend knows about the moment, for `steeringKeysFor`. */
export interface SteeringLegendState {
  level: SteeringContext;
  sideRegion: boolean;
  /** The region cursor is in the settings dialog. */
  settingsRegion?: boolean;
  /** The region cursor is on the top bar. */
  headerRegion?: boolean;
  /** The region cursor is on the root window's bar (Root view). */
  chromeRegion?: boolean;
  /** The Root view is up: steering's tab levels are Root's, and ↑ from them
   *  climbs to the window's bar. */
  inRoot?: boolean;
  /** The region cursor is in the dialog or menu on top. */
  overlayRegion?: boolean;
  cockpitRegion?: boolean;
  cockpitRoster?: boolean;
  /** That dialog is steering's own "are you sure" (W, K). */
  steeringConfirm?: boolean;
  /** A card floats over the active tab's terminal. */
  tabCard?: boolean;
  /** The active agent tab's Chat lists subagents, or shows one. */
  subagents?: boolean;
  /** The active agent tab's Chat shows queued prompts (Send now / Cancel and edit). */
  queue?: boolean;
  multiPane: boolean;
  apps: { mail: boolean; calendar: boolean; todo: boolean };
  /** The active tab is a live terminal (↓ scrolls it). */
  terminal?: boolean;
  /** The active tab shows a document that scrolls (↓ scrolls it). */
  document?: boolean;
  /** The active tab draws a Reader view strip: the view it shows now. */
  reader?: { view: ReaderViewId };
  /** The active scope has popped-out subwindows. */
  popouts?: boolean;
  /** The active tab asks: the digits answer it. */
  question?: boolean;
  /** Back has a tab to return to. */
  jumpBack?: boolean;
  /** The agent keys the active tab takes; unset = none. */
  agent?: { clear: boolean; plan: boolean; goal: boolean; prompt: boolean };
  /** How many tabs, in every scope, need an answer / work / finished unseen. */
  statusCounts: { decision: number; working: number; done: number };
  /** Steering runs in a popout window: no projects level, ↑ climbs to its
   *  title bar, and the main window's keys are listed as the `main` group. */
  popout?: boolean;
}

/** The tab's Reader shows Diffs or Files, which answer the scroll level
 *  themselves; the xterm underneath stays registered. */
function readerPanelShown(s: SteeringLegendState): boolean {
  return s.reader?.view === "changes" || s.reader?.view === "files";
}

function steeringConditionHolds(cond: SteeringCondition, s: SteeringLegendState): boolean {
  switch (cond) {
    case "stepsPanes":
      return s.level === "panes" && s.multiPane;
    case "stepsTabs":
      return s.level === "tabs" || (s.level === "panes" && !s.multiPane);
    case "tabsMultiPane":
      return s.level === "tabs" && s.multiPane;
    case "upToProjects":
      return !s.inRoot && !s.popout && (s.level === "panes" || (s.level === "tabs" && !s.multiPane));
    case "upToChrome":
      return !!s.inRoot && (s.level === "panes" || (s.level === "tabs" && !s.multiPane));
    case "upToTitleBar":
      return !!s.popout && (s.level === "panes" || (s.level === "tabs" && !s.multiPane));
    case "titleBarRegion":
      return !!s.popout && !!s.chromeRegion;
    case "inPopout":
      return !!s.popout;
    case "sideRegion":
      return s.sideRegion;
    case "settingsRegion":
      return !!s.settingsRegion;
    case "headerRegion":
      return !!s.headerRegion;
    case "chromeRegion":
      return !!s.chromeRegion && !s.popout;
    case "overlayRegion":
      return !!s.overlayRegion;
    case "steeringConfirm":
      return !!s.overlayRegion && !!s.steeringConfirm;
    case "cockpitRegion": return !!s.cockpitRegion;
    case "cockpitRoster": return !!s.cockpitRoster;
    case "notCockpitRoster": return !s.cockpitRoster;
    case "walkRegion":
      return !s.headerRegion && !s.chromeRegion;
    case "tabCard":
      return !!s.tabCard;
    case "subagents":
      return !!s.subagents;
    case "agentPrompt":
      return !!s.agent?.prompt;
    case "queue":
      return !!s.queue;
    case "intoTerminal":
      return !!s.terminal && !readerPanelShown(s) && steeringConditionHolds("stepsTabs", s);
    case "intoReader":
      return !!s.terminal && readerPanelShown(s) && steeringConditionHolds("stepsTabs", s);
    case "intoDocument":
      return !s.terminal && !!s.document && steeringConditionHolds("stepsTabs", s);
    case "scrolls":
      return !!s.terminal || !!s.document;
    case "inTerminal":
      return !!s.terminal && !readerPanelShown(s);
    case "readerViews":
      return !!s.reader;
    case "inChanges":
      return s.reader?.view === "changes";
    case "inFiles":
      return s.reader?.view === "files";
    case "inDocument":
      return !s.terminal;
    case "popouts":
      return !!s.popouts;
    case "question":
      return !!s.question;
    case "noQuestion":
      return !s.question;
    case "jumpBack":
      return !!s.jumpBack;
    default:
      return !!s.apps[cond];
  }
}

/** The keys that act right now — the legend's rows, in table order. In a
 *  popout the main window's keys move to their own `main` group. */
export function steeringKeysFor(s: SteeringLegendState): SteeringKeyDef[] {
  const rows = STEERING_KEYS.filter(
    (k) =>
      k.levels.includes(s.level) &&
      (!k.when || steeringConditionHolds(k.when, s)) &&
      (!k.status || s.statusCounts[k.status] > 0),
  );
  if (!s.popout) return rows;
  return rows.map((k) =>
    k.actions.length === 1 && POPOUT_MAIN_ONLY.has(k.actions[0]) ? { ...k, group: "main" as const } : k,
  );
}

/** The key text of a steering row, from the user's steering bindings. */
export function steeringRowLabel(row: SteeringKeyDef, overrides: SteeringKeyMap | null | undefined): string {
  if (row.slots) return steeringSlotKeys(overrides);
  const keys = steeringRowKeys(row.actions, overrides, !!row.pair);
  return row.shift && keys !== "—" ? `Shift+${keys}` : keys;
}

/**
 * The panel toggle's default key on THIS desktop right now: the bare Super key
 * where the desktop leaves it to the focused window (a Linux desktop that does
 * not answer it itself), F9 everywhere else — macOS uses Cmd as the chord
 * modifier, Windows gives the Win key to the OS, GNOME and KDE take it for
 * their overview/launcher. Read live because the desktop is a backend answer
 * (see lib/shortcuts/superKey.ts); the key the user actually has, override
 * included, is `livePanelToggleLabel` in `shortcutHint.ts`.
 */
export function livePanelToggleKey(): string {
  return PLATFORM === "linux" && !desktopOwnsSuperKey() ? LONE_SUPER.key : "F9";
}

const PANE_LEVELS: readonly SteeringContext[] = ["panes", "tabs"];
const BASE_LEVELS: readonly SteeringContext[] = ["projects", "panes", "tabs"];
const ALL_LEVELS: readonly SteeringContext[] = ["projects", "panes", "tabs", "scroll", "region"];

/**
 * The in-steering-mode rows, grouped by the level they act on, in display
 * order — the one source of truth for the legend overlay (which shows the
 * current level's, `steeringKeysFor`), the shortcut cheat sheet, and any lesson
 * surface. The keys themselves are the user's steering bindings
 * (`steeringBindings.ts`), which `useKeyboard`'s steering handler resolves too. Digit mapping on the project level: 1 = root scope, 2 =
 * the first project pill (display order) — the same ring `cycleProject` walks.
 * Letters mean one thing per level, so N is a new project up top and a new
 * shell inside a pane.
 */
export const STEERING_KEYS: SteeringKeyDef[] = [
  // Projects.
  { actions: ["left", "right"], pair: true, labelKey: "steering.project.label", descKey: "steering.project.desc", levels: ["projects"], group: "move" },
  { actions: [], slots: true, labelKey: "steering.jump.label", descKey: "steering.jump.desc", levels: ["projects"], group: "move" },
  { actions: ["down"], labelKey: "steering.into.label", descKey: "steering.into.desc", levels: ["projects"], group: "move" },
  { actions: ["up"], labelKey: "steering.header.label", descKey: "steering.header.desc", levels: ["projects"], group: "move" },
  { actions: ["newProject"], labelKey: "steering.newProject.label", descKey: "steering.newProject.desc", levels: ["projects"], group: "new" },
  // Subwindows and their tabs.
  { actions: ["left", "right"], pair: true, labelKey: "steering.focus.label", descKey: "steering.focus.desc", levels: ["panes"], when: "stepsPanes", group: "move" },
  { actions: ["nextTab"], labelKey: "steering.tabKey.label", descKey: "steering.tabKey.desc", levels: PANE_LEVELS, group: "move" },
  { actions: ["left", "right"], pair: true, labelKey: "steering.tabs.label", descKey: "steering.tabs.desc", levels: PANE_LEVELS, when: "stepsTabs", group: "move" },
  { actions: ["left", "right"], pair: true, shift: true, labelKey: "steering.focusShift.label", descKey: "steering.focusShift.desc", levels: ["tabs"], when: "tabsMultiPane", group: "move" },
  { actions: ["down"], labelKey: "steering.intoTabs.label", descKey: "steering.intoTabs.desc", levels: ["panes"], when: "stepsPanes", group: "move" },
  { actions: ["down"], labelKey: "steering.intoTerminal.label", descKey: "steering.intoTerminal.desc", levels: PANE_LEVELS, when: "intoTerminal", group: "move" },
  { actions: ["down"], labelKey: "steering.intoDocument.label", descKey: "steering.intoDocument.desc", levels: PANE_LEVELS, when: "intoDocument", group: "move" },
  { actions: ["down"], labelKey: "steering.intoReader.label", descKey: "steering.intoReader.desc", levels: PANE_LEVELS, when: "intoReader", group: "move" },
  { actions: ["up"], labelKey: "steering.upPanes.label", descKey: "steering.upPanes.desc", levels: ["tabs"], when: "tabsMultiPane", group: "move" },
  { actions: ["up"], labelKey: "steering.up.label", descKey: "steering.up.desc", levels: PANE_LEVELS, when: "upToProjects", group: "move" },
  { actions: ["up"], labelKey: "steering.upChrome.label", descKey: "steering.upChrome.desc", levels: PANE_LEVELS, when: "upToChrome", group: "move" },
  { actions: ["up"], labelKey: "steering.upTitleBar.label", descKey: "steering.upTitleBar.desc", levels: PANE_LEVELS, when: "upToTitleBar", group: "move" },
  { actions: ["newShell"], labelKey: "steering.newShell.label", descKey: "steering.newShell.desc", levels: PANE_LEVELS, group: "new" },
  { actions: ["newMonitor"], labelKey: "steering.newMonitor.label", descKey: "steering.newMonitor.desc", levels: PANE_LEVELS, group: "new" },
  { actions: [], slots: true, labelKey: "steering.newAgent.label", descKey: "steering.newAgent.desc", levels: PANE_LEVELS, when: "noQuestion", agentSlots: true, group: "new" },
  { actions: ["newTabMenu"], labelKey: "steering.newTabMenu.label", descKey: "steering.newTabMenu.desc", levels: PANE_LEVELS, group: "new" },
  { actions: ["files"], labelKey: "steering.files.label", descKey: "steering.files.desc", levels: PANE_LEVELS, group: "act" },
  // The Reader's view cycle: plain Tab on, Shift+Tab back (the one binding, read
  // with Shift in `useKeyboard`), each with its own legend row.
  { actions: ["readerView"], labelKey: "steering.readerView.label", descKey: "steering.readerView.desc", levels: [...PANE_LEVELS, "scroll"], when: "readerViews", group: "act" },
  { actions: ["readerView"], shift: true, labelKey: "steering.readerViewBack.label", descKey: "steering.readerViewBack.desc", levels: [...PANE_LEVELS, "scroll"], when: "readerViews", group: "act" },
  { actions: ["closeTab"], labelKey: "steering.closeTab.label", descKey: "steering.closeTab.desc", levels: PANE_LEVELS, group: "act" },
  { actions: ["tabCard"], labelKey: "steering.tabCard.label", descKey: "steering.tabCard.desc", levels: PANE_LEVELS, when: "tabCard", group: "act" },
  { actions: ["subagents"], labelKey: "steering.subagents.label", descKey: "steering.subagents.desc", levels: PANE_LEVELS, when: "subagents", group: "agent" },
  { actions: [], slots: true, labelKey: "steering.answer.label", descKey: "steering.answer.desc", levels: [...PANE_LEVELS, "scroll"], when: "question", group: "agent" },
  { actions: ["agentPrompt"], labelKey: "steering.agentPrompt.label", descKey: "steering.agentPrompt.desc", levels: [...PANE_LEVELS, "scroll"], when: "agentPrompt", group: "agent" },
  { actions: ["queueSend"], labelKey: "steering.queueSend.label", descKey: "steering.queueSend.desc", levels: [...PANE_LEVELS, "scroll"], when: "queue", group: "agent" },
  { actions: ["queuePull"], labelKey: "steering.queuePull.label", descKey: "steering.queuePull.desc", levels: [...PANE_LEVELS, "scroll"], when: "queue", group: "agent" },
  { actions: ["exit", "work"], labelKey: "steering.work.label", descKey: "steering.work.desc", levels: [...PANE_LEVELS, "scroll"], group: "mode" },
  { actions: ["pageUp", "pageDown"], pair: true, labelKey: "steering.page.label", descKey: "steering.page.desc", levels: [...PANE_LEVELS, "scroll"], when: "scrolls", group: "move" },
  // Inside a terminal or a document (its tab's ↓): Shift scrolls a whole screen.
  { actions: ["up", "down"], pair: true, labelKey: "steering.scroll.label", descKey: "steering.scroll.desc", levels: ["scroll"], when: "inTerminal", group: "move" },
  { actions: ["right"], labelKey: "steering.scrollLive.label", descKey: "steering.scrollLive.desc", levels: ["scroll"], when: "inTerminal", group: "move" },
  { actions: ["left"], labelKey: "steering.scrollOut.label", descKey: "steering.scrollOut.desc", levels: ["scroll"], when: "inTerminal", group: "move" },
  { actions: ["up", "down"], pair: true, labelKey: "steering.scrollDocument.label", descKey: "steering.scrollDocument.desc", levels: ["scroll"], when: "inDocument", group: "move" },
  { actions: ["right"], labelKey: "steering.scrollEnd.label", descKey: "steering.scrollEnd.desc", levels: ["scroll"], when: "inDocument", group: "move" },
  { actions: ["left"], labelKey: "steering.scrollOutDocument.label", descKey: "steering.scrollOutDocument.desc", levels: ["scroll"], when: "inDocument", group: "move" },
  // Inside the Reader's Files view (`when: "inFiles"`, levels ["scroll"]); the
  // Files step fills this block.
  // -- inside Files: begin
  { actions: ["up", "down"], pair: true, labelKey: "steering.readerFiles.walk.label", descKey: "steering.readerFiles.walk.desc", levels: ["scroll"], when: "inFiles", group: "move" },
  { actions: ["up", "down"], pair: true, shift: true, labelKey: "steering.readerFiles.section.label", descKey: "steering.readerFiles.section.desc", levels: ["scroll"], when: "inFiles", group: "move" },
  { actions: ["left", "right"], pair: true, labelKey: "steering.readerFiles.scroll.label", descKey: "steering.readerFiles.scroll.desc", levels: ["scroll"], when: "inFiles", group: "move" },
  { actions: ["viewOpen"], labelKey: "steering.readerFiles.open.label", descKey: "steering.readerFiles.open.desc", levels: ["scroll"], when: "inFiles", group: "act" },
  { actions: ["viewOpenAlt"], labelKey: "steering.readerFiles.show.label", descKey: "steering.readerFiles.show.desc", levels: ["scroll"], when: "inFiles", group: "act" },
  // -- inside Files: end
  // Inside the Reader's Diffs view (`when: "inChanges"`, levels ["scroll"]); the
  // Diffs step fills this block, its keys come from the `inside` bindings.
  // -- inside Diffs: begin
  { actions: ["left", "right"], pair: true, labelKey: "steering.changes.scroll.label", descKey: "steering.changes.scroll.desc", levels: ["scroll"], when: "inChanges", group: "move" },
  { actions: ["up", "down"], pair: true, labelKey: "steering.changes.card.label", descKey: "steering.changes.card.desc", levels: ["scroll"], when: "inChanges", group: "move" },
  { actions: ["up", "down"], pair: true, shift: true, labelKey: "steering.changes.file.label", descKey: "steering.changes.file.desc", levels: ["scroll"], when: "inChanges", group: "move" },
  { actions: ["viewToggle"], labelKey: "steering.changes.fold.label", descKey: "steering.changes.fold.desc", levels: ["scroll"], when: "inChanges", group: "act" },
  { actions: ["viewNew"], labelKey: "steering.changes.new.label", descKey: "steering.changes.new.desc", levels: ["scroll"], when: "inChanges", group: "act" },
  { actions: ["viewMode"], labelKey: "steering.changes.layout.label", descKey: "steering.changes.layout.desc", levels: ["scroll"], when: "inChanges", group: "act" },
  { actions: ["viewOpen"], labelKey: "steering.changes.open.label", descKey: "steering.changes.open.desc", levels: ["scroll"], when: "inChanges", group: "act" },
  { actions: ["viewOpenAlt"], labelKey: "steering.changes.openDiff.label", descKey: "steering.changes.openDiff.desc", levels: ["scroll"], when: "inChanges", group: "act" },
  { actions: ["viewNote"], labelKey: "steering.changes.note.label", descKey: "steering.changes.note.desc", levels: ["scroll"], when: "inChanges", group: "act" },
  // -- inside Diffs: end
  // The region cursor (side panel, header apps, + menu, settings, the top bar,
  // any dialog or menu on top).
  { actions: ["up", "down"], pair: true, labelKey: "steering.move.label", descKey: "steering.move.desc", levels: ["region"], when: "walkRegion", group: "move" },
  { actions: ["left", "right"], pair: true, labelKey: "steering.move.label", descKey: "steering.headerWalk.desc", levels: ["region"], when: "headerRegion", group: "move" },
  { actions: ["down"], labelKey: "steering.headerOpen.label", descKey: "steering.headerOpen.desc", levels: ["region"], when: "headerRegion", group: "act" },
  { actions: ["left", "right"], pair: true, labelKey: "steering.move.label", descKey: "steering.chromeWalk.desc", levels: ["region"], when: "chromeRegion", group: "move" },
  { actions: ["down"], labelKey: "steering.chromeOpen.label", descKey: "steering.chromeOpen.desc", levels: ["region"], when: "chromeRegion", group: "act" },
  { actions: ["up"], labelKey: "steering.up.label", descKey: "steering.up.desc", levels: ["region"], when: "chromeRegion", group: "move" },
  { actions: ["left", "right"], pair: true, labelKey: "steering.move.label", descKey: "steering.titleBarWalk.desc", levels: ["region"], when: "titleBarRegion", group: "move" },
  { actions: ["down"], labelKey: "steering.titleBarDown.label", descKey: "steering.titleBarDown.desc", levels: ["region"], when: "titleBarRegion", group: "move" },
  { actions: ["left", "right"], pair: true, labelKey: "steering.overlayRow.label", descKey: "steering.overlayRow.desc", levels: ["region"], when: "overlayRegion", group: "move" },
  { actions: ["left"], labelKey: "steering.sideParent.label", descKey: "steering.sideParent.desc", levels: ["region"], when: "sideRegion", group: "move" },
  { actions: ["right"], labelKey: "steering.sideEnter.label", descKey: "steering.sideEnter.desc", levels: ["region"], when: "sideRegion", group: "move" },
  // The view tabs wear these keys themselves (`SideViewKey`); the bar lists them too.
  { actions: [], slots: true, labelKey: "steering.sideViewJump.label", descKey: "steering.sideViewJump.desc", levels: ["region"], when: "sideRegion", group: "move" },
  { actions: ["left", "right"], pair: true, labelKey: "steering.settingsPage.label", descKey: "steering.settingsPage.desc", levels: ["region"], when: "settingsRegion", group: "move" },
  { actions: ["confirm"], labelKey: "steering.confirm.label", descKey: "steering.confirm.desc", levels: ["region"], when: "steeringConfirm", group: "act" },
  { actions: ["cockpitPanel"], labelKey: "cockpit.keys.panel", descKey: "cockpit.keys.panelHint", levels: ["region"], when: "cockpitRegion", group: "move" },
  { actions: ["cockpitUp"], labelKey: "cockpit.keys.up", descKey: "cockpit.keys.up", levels: ["region"], when: "cockpitRoster", group: "act" },
  { actions: ["cockpitDown"], labelKey: "cockpit.keys.down", descKey: "cockpit.keys.down", levels: ["region"], when: "cockpitRoster", group: "act" },
  { actions: ["cockpitJump"], labelKey: "cockpit.keys.jump", descKey: "cockpit.keys.jump", levels: ["region"], when: "cockpitRoster", group: "act" },
  { actions: ["cockpitShow"], labelKey: "cockpit.keys.show", descKey: "cockpit.keys.show", levels: ["region"], when: "cockpitRoster", group: "act" },
  { actions: ["cockpitContinue"], labelKey: "cockpit.keys.continue", descKey: "cockpit.keys.continue", levels: ["region"], when: "cockpitRoster", group: "act" },
  { actions: ["cockpitFilter"], labelKey: "cockpit.keys.filter", descKey: "cockpit.keys.filter", levels: ["region"], when: "cockpitRoster", group: "act" },
  { actions: ["press"], labelKey: "steering.press.label", descKey: "steering.press.desc", levels: ["region"], when: "notCockpitRoster", group: "act" },
  { actions: ["search"], labelKey: "steering.search.label", descKey: "steering.search.desc", levels: ["region"], when: "notCockpitRoster", group: "act" },
  { actions: ["menu"], labelKey: "steering.menu.label", descKey: "steering.menu.desc", levels: [...BASE_LEVELS, "region"], group: "act" },
  // Wherever the tab bars are. Shift walks the status jumps backwards.
  { actions: ["mail"], labelKey: "steering.mail.label", descKey: "steering.mail.desc", levels: BASE_LEVELS, when: "mail", group: "open" },
  { actions: ["calendar"], labelKey: "steering.calendar.label", descKey: "steering.calendar.desc", levels: BASE_LEVELS, when: "calendar", group: "open" },
  { actions: ["todo"], labelKey: "steering.todo.label", descKey: "steering.todo.desc", levels: BASE_LEVELS, when: "todo", group: "open" },
  { actions: ["cockpit"], labelKey: "steering.cockpit.label", descKey: "steering.cockpit.desc", levels: BASE_LEVELS, group: "open" },
  { actions: ["nextDecision"], labelKey: "steering.nextDecision.label", descKey: "steering.nextDecision.desc", levels: BASE_LEVELS, status: "decision", group: "status" },
  { actions: ["nextWorking"], labelKey: "steering.nextWorking.label", descKey: "steering.nextWorking.desc", levels: BASE_LEVELS, status: "working", group: "status" },
  { actions: ["nextDone"], labelKey: "steering.nextDone.label", descKey: "steering.nextDone.desc", levels: BASE_LEVELS, status: "done", group: "status" },
  { actions: ["jumpBack"], labelKey: "steering.jumpBack.label", descKey: "steering.jumpBack.desc", levels: BASE_LEVELS, when: "jumpBack", group: "status" },
  { actions: ["sidePanel"], labelKey: "steering.sidePanel.label", descKey: "steering.sidePanel.desc", levels: BASE_LEVELS, group: "open" },
  { actions: ["panels"], labelKey: "steering.panels.label", descKey: "steering.panels.desc", levels: BASE_LEVELS, group: "open" },
  { actions: ["settings"], labelKey: "steering.settings.label", descKey: "steering.settings.desc", levels: BASE_LEVELS, group: "open" },
  { actions: ["jumpProject"], labelKey: "steering.jumpProject.label", descKey: "steering.jumpProject.desc", levels: BASE_LEVELS, group: "move" },
  { actions: ["popout"], labelKey: "steering.popout.label", descKey: "steering.popout.desc", levels: BASE_LEVELS, when: "popouts", group: "move" },
  // A popout's one way back to the main window, from every level of it
  // (`mainWindow`); first in its bar, and in the cheat sheet of a popout only.
  { actions: ["mainWindow"], labelKey: "steering.mainWindow.label", descKey: "steering.mainWindow.desc", levels: [...PANE_LEVELS, "scroll", "region"], when: "inPopout", group: "main" },
  { actions: ["help"], labelKey: "steering.help.label", descKey: "steering.help.desc", levels: ALL_LEVELS, group: "mode" },
  { actions: ["legend"], labelKey: "steering.legend.label", descKey: "steering.legend.desc", levels: ALL_LEVELS, group: "mode" },
  { actions: ["back"], labelKey: "steering.back.label", descKey: "steering.back.desc", levels: ["region"], group: "mode" },
  { actions: ["sidePanel"], labelKey: "steering.sidePanelBack.label", descKey: "steering.sidePanelBack.desc", levels: ["region"], when: "sideRegion", group: "mode" },
  { actions: ["exit", "work"], labelKey: "steering.exit.label", descKey: "steering.exit.desc", levels: ["projects"], group: "mode" },
];
