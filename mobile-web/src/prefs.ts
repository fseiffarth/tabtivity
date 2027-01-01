// Small view preferences the phone keeps for itself: a filter the reader set is
// theirs, not the desktop's, so these never cross the bridge. The desktop board
// has its own `hideDone` in `stores/todo` and deliberately does not persist it
// there — a filter that survives a relaunch is how a card goes missing. On the
// phone the same toggle sits above a one-column list that is re-mounted by every
// tab switch, so "hide done" was being asked for again a dozen times a session.

import { storageKey } from "../../src/lib/brand";
import { readJson, writeJson } from "../../src/lib/persist";

const PREFIX = storageKey("mobile.");

type FlagStorage = Pick<Storage, "getItem" | "setItem">;

/** `projectsAgents` is the Projects section's mode rather than a filter: with it
 * set, that tab opens on the flat cross-project list of agent tabs that are
 * working, waiting or done. It is stored for the same reason as the others —
 * the section is re-mounted by every tab switch and by every trip into a
 * terminal, and re-picking the mode on each return is the whole cost of using
 * it as a triage list. `focusReadAloud` is the Reader speaking each new answer:
 * whoever listens to one session while their hands are busy listens to the
 * next one too. `voiceRemote` sends dictation to the phone's speech service
 * even where the browser could recognize on the device: often the better ear,
 * at the price of the audio leaving the phone — so it is a choice, off unset.
 * `markupAutoReload` loads a PDF the agent changed under the marks as soon as
 * it finishes (`MarkupView`), read with an on fallback. `markupSubagents`
 * has each Submit handed to a new subagent of the tab's agent
 * (`markupForSubagent`), off unset. `markupDirect` is **Apply marks
 * directly** (`markupInstruction.ts`), read with an on fallback.
 * `projectHintReorder`, `projectHintSwipe`, `projectHintHold`, `homeHintReorder` and `homeHintHold` are the
 * gesture hints under the project screen's and Home's lists, set once one is
 * dismissed or its gesture has been used: a hint read every visit is noise.
 * `projectNoteRemote`, `projectNoteContainer` and `projectNoteVm` hide the
 * project screen's line on what the phone reaches for that project type, once
 * its × was tapped: the line is the same for every project of the type.
 * `hintAgentHold`, `hintAgentDefault`, `hintProjectFiles`, `hintChatTools`, `hintTabCard`, `hintSendHold`,
 * `hintChatMenu`, `hintSentFiles`, `hintChatSwipe`, `hintMarkup`, `hintStatusLine` and the to-do, mail and calendar
 * screens' `hintTodo*`, `hintMail*`, `hintCalendar*` suppress individual
 * tips: written by the old Never show this message again checkbox, still
 * honoured, cleared by Reset tips. `hintSteering` is set by the first hardware
 * keydown, which shows the keyboard-steering tip once (`SteeringBar`), likewise
 * cleared by Reset tips. `hintsOff` is the tips' Turn off tips
 * button, undone under This device → Tips.
 * `limitBars` shows the facts row's usage limits as bars rather than
 * percentages, off unset. `focusHandsFree` is the Focus composer's hands-free
 * loop (`shared/handsFree.ts`): a pause sends the dictation after a cancel
 * window and the mic opens again once the answer is over, off unset.
 * `voiceBrief` reads answers aloud in brief — headings and first sentences
 * (`shared/voiceReading.ts`) — rather than whole, off unset. `lanternCalm`
 * is Lantern's Calm motion on this phone (`uiStyle.ts`), off unset. */
// `projectsGrid` and `projectsBoxes` remember the Home project list layout on
// this device: boxes when `projectsBoxes` is set, else grid or list.
// `chatOverviewPane` is the pane on the right of a landscape tablet's chat
// (`ChatOverview`: the session overview, the files library or a file): open or
// closed as this device left it, on unset. It took over from `chatFilesPane`,
// the files pane docked there before (off unset), which is only read, once, as
// its fallback (`readOverviewPane`), so a pane left closed stays closed. `splitListHidden`
// folds Home's project list away beside an open project on a landscape tablet,
// so the project takes the whole window, and under Lantern beside an open chat;
// off unset. `chatRailFolded` folds the
// project's tabs rail beside a landscape tablet's chat (`ChatTabsRail`) to its
// 64 px tiles; off unset. `filesFull` puts the project's files and an open file
// over the whole window of a wide screen instead of beside the chat or the folder
// (`FilesFull`); off unset.
export type MobileFlag = "chatFilesPane" | "chatOverviewPane" | "chatRailFolded" | "splitListHidden" | "filesFull" | "projectsGrid" | "projectsBoxes" | "todoHideDone" | "todoHideArchived" | "projectsAgents" | "focusReadAloud" | "voiceRemote" | "markupAutoReload" | "markupSubagents" | "markupDirect" | "projectHintReorder" | "projectHintSwipe" | "projectHintHold" | "homeHintReorder" | "homeHintHold" | "projectNoteRemote" | "projectNoteRemoteOnly" | "projectNoteContainer" | "projectNoteVm" | "limitBars" | "hintAgentHold" | "hintAgentDefault" | "hintProjectFiles" | "hintChatTools" | "hintTabCard" | "hintSendHold" | "hintChatMenu" | "hintSentFiles" | "hintChatSwipe" | "hintMarkup" | "hintStatusLine" | "hintTodoCards" | "hintTodoBoard" | "hintMailMove" | "hintMailWrite" | "hintCalendarViews" | "hintCalendarManage" | "hintSteering" | "hintsOff" | "focusHandsFree" | "voiceBrief" | "lanternCalm";

/**
 * `fallback` is what an unset flag means, and it is a real parameter rather than
 * a hardcoded `false` because "hide archived" ships **on**: an archive is where
 * cards are put to stop looking at them, so the phone that has never been told
 * otherwise should not open on a column of them. Only the two stored strings
 * answer the question — anything else (a cleared store, a hand-edited value)
 * falls back, so an on-by-default flag can never be turned off by accident.
 */
export function readFlag(name: MobileFlag, fallback = false, storage?: FlagStorage): boolean {
  try {
    const stored = (storage ?? localStorage).getItem(`${PREFIX}${name}`);
    return stored === "1" ? true : stored === "0" ? false : fallback;
  } catch {
    // Storage can be unavailable in a private browser; the flag keeps its
    // default for the session.
    return fallback;
  }
}

export function writeFlag(name: MobileFlag, value: boolean, storage?: FlagStorage): void {
  try {
    (storage ?? localStorage).setItem(`${PREFIX}${name}`, value ? "1" : "0");
  } catch {
    // See readFlag.
  }
}

/** Whether the pane beside a landscape tablet's chat is open (`chatOverviewPane`,
 * on unset). Unset, the retired `chatFilesPane` answers once and its answer is
 * stored as the new flag, so whoever had closed the files pane does not find
 * the new pane open. */
export function readOverviewPane(storage?: FlagStorage): boolean {
  const stored = readFlag("chatOverviewPane", true, storage);
  if (stored === readFlag("chatOverviewPane", false, storage)) return stored;
  const open = readFlag("chatFilesPane", true, storage);
  writeFlag("chatOverviewPane", open, storage);
  return open;
}

/** A choice among named options, kept the way the flags are. `speechLang` is
 * the language the phone speaks and listens in (`speechLang.ts`), which is a
 * property of this phone and its owner rather than of the session — so it
 * stays here and never crosses the bridge. `agentsSort` is
 * the Agents list's order (`shared/agentSort.ts`); the desktop remembers its
 * own copy of the same choice, since a phone and a laptop are not necessarily
 * looking at the list for the same reason. `projectTabsSort` is the same choice
 * for one project screen's tab list, kept apart from it because the two lists
 * are read for different things: the cross-project Agents list is triage, while
 * a project's own tabs are a place the reader arranges by hand. `mailAccount`
 * is the mail account the Mail tab opens on: an id the desktop handed out,
 * checked against the accounts it lists before it is used. `theme` is the
 * phone's own theme (`theme.ts`), and `desktopTheme` the desktop's as last
 * reported, so a cold open that follows it paints right before the bridge
 * answers. `markupInstruction` is free text rather than a choice — what a
 * Mark up Submit tells the agent (`markupInstruction.ts`) — kept here all the
 * same, since it is just as much this phone's own; `markupAsk` is its
 * asking dial, a digit 0–4. `markupOpen` is the mode
 * a markable PDF opens in (`markupOpen.ts`). `newTabAgent` is the agent a
 * tap on the project screen's ＋ starts (`newTabDefault.ts`), an id the
 * desktop's catalog lists, or `api:<id>` / `local:<id>` for the sheet's API and
 * local-model rows, whose `newTabLabel` is the name it was starred under; unset,
 * the desktop's default agent is used. `voiceRate` is read-aloud's speaking
 * rate, one of `speechOutput.ts` `READING_RATES`, stepped by "faster" /
 * "slower"; unset, the voice's own pace. `uiStyle` is the phone's own
 * interface (`uiStyle.ts`: Same as desktop, Classic or Lantern) and
 * `desktopUiStyle` the desktop's as `/status` last reported it. `scanFilter`
 * is the clean-up the document scanner gives a new page (`scan/ScanView.tsx`),
 * the one picked last; unset, `auto`. */
export type MobileChoice = "agentsSort" | "projectTabsSort" | "speechLang" | "mailAccount" | "theme" | "desktopTheme" | "markupInstruction" | "markupApply" | "markupAsk" | "markupOpen" | "newTabAgent" | "newTabLabel" | "voiceRate" | "uiStyle" | "desktopUiStyle" | "scanFilter";

export function readChoice<T extends string>(name: MobileChoice, accept: (value: unknown) => value is T, fallback: T, storage?: FlagStorage): T {
  try {
    const stored = (storage ?? localStorage).getItem(`${PREFIX}${name}`);
    return accept(stored) ? stored : fallback;
  } catch {
    return fallback;
  }
}

export function writeChoice(name: MobileChoice, value: string, storage?: FlagStorage): void {
  try {
    (storage ?? localStorage).setItem(`${PREFIX}${name}`, value);
  } catch {
    // See readFlag.
  }
}

/** An ordered list of ids, kept the way the flags are. `projectOrder` is the
 * home list's hand-arranged project order (`projectOrder.ts`): ids in the order
 * the reader dragged them into, which is this phone's own and never the
 * desktop's. It can name projects the list is not showing right now — see
 * `mergeProjectOrder`. */
export type MobileOrder = "projectOrder";

/** `todoCollapsedColumns` is a set rather than an order — the ids of the to-do
 * board's columns the reader has folded shut — and it rides on the same storage
 * because it is the same shape: a short list of ids this phone keeps to itself,
 * of which only membership is ever read back. `homeFoldedBoxes` is the same: the
 * box rows folded shut in Home's box layout. */
export type MobileIdList = MobileOrder | "todoCollapsedColumns" | "homeFoldedBoxes";

/** How many ids one order keeps. A phone that has been used for a year should
 * not carry a list of every project it ever saw, and the ids that matter are
 * the ones near the front: a drag rewrites the block it touched and the tail is
 * what has not been looked at in longest. */
const ORDER_CAP = 200;

/** The stored order, or an empty list — which means "nothing has been placed",
 * and leaves every row in the order the host sent. Anything that is not an
 * array of strings (a hand-edited value, a half-written entry) is read as that
 * same empty list rather than being trusted into the sort. */
export function readOrder(name: MobileIdList, storage?: FlagStorage): string[] {
  return readJson(`${PREFIX}${name}`, (parsed) =>
    Array.isArray(parsed) && parsed.every((id): id is string => typeof id === "string") ? parsed : [], [], storage);
}

export function writeOrder(name: MobileIdList, ids: readonly string[], storage?: FlagStorage): void {
  writeJson(`${PREFIX}${name}`, ids.slice(0, ORDER_CAP), storage);
}

/** Which output view a terminal opens in: whatever the reader last chose for
 * that *agent* — keyed by the
 * agent behind the tab ("Claude Code", "Codex"; shells share one key), since
 * whether Focus reads a session well is a property of the TUI, not of the
 * tab: a reader who moved their Claude tab to Focus wants the next Claude tab
 * there too, and a shell they keep on Terminal stays there. `null` until they
 * choose: the screen then picks — Focus on an agent tab whose stored session
 * reads, Terminal otherwise. */
export type TerminalViewChoice = "focus" | "terminal";

function viewKey(agent: string): string {
  return `${PREFIX}view.${agent.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-") || "agent"}`;
}

export function readTerminalView(agent: string, storage?: FlagStorage): TerminalViewChoice | null {
  try {
    const stored = (storage ?? localStorage).getItem(viewKey(agent));
    return stored === "focus" || stored === "terminal" ? stored : null;
  } catch {
    return null;
  }
}

export function writeTerminalView(agent: string, view: TerminalViewChoice, storage?: FlagStorage): void {
  try {
    (storage ?? localStorage).setItem(viewKey(agent), view);
  } catch {
    // See readFlag.
  }
}

/** How often each tip's Read button was pressed on this phone, by tip; every
 * read halves the tip's chance of showing again (`src/lib/hintChance.ts`).
 * Anything that is not a map of counts reads as none read. */
export function readHintReads(storage?: FlagStorage): Record<string, number> {
  return readJson(`${PREFIX}hintReads`, (parsed) => {
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, number] => typeof entry[1] === "number" && entry[1] > 0));
  }, {}, storage);
}

export function writeHintReads(reads: Record<string, number> | undefined, storage?: FlagStorage): void {
  writeJson(`${PREFIX}hintReads`, reads, storage);
}

/** When each tip last came up on this phone (ms since the epoch), by tip, so a
 * spot's tips take turns (`HintQueue`) across reloads too. Anything that is not
 * a map of times reads as never shown. */
export function readHintShown(storage?: FlagStorage): Record<string, number> {
  return readJson(`${PREFIX}hintShown`, (parsed) => {
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, number] => typeof entry[1] === "number" && Number.isFinite(entry[1])));
  }, {}, storage);
}

export function writeHintShown(shown: Record<string, number> | undefined, storage?: FlagStorage): void {
  writeJson(`${PREFIX}hintShown`, shown, storage);
}

/** When the last tip card came up on this phone (ms since the epoch), so the
 * next waits out `HintMessage`'s half hour across reloads too. 0 when none. */
export function readTipShownAt(storage?: FlagStorage): number {
  return readJson(`${PREFIX}tipShownAt`, (parsed) => typeof parsed === "number" && Number.isFinite(parsed) ? parsed : 0, 0, storage);
}

export function writeTipShownAt(at: number | undefined, storage?: FlagStorage): void {
  writeJson(`${PREFIX}tipShownAt`, at, storage);
}
