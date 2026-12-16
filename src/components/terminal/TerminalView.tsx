import { TerminalLimitHandoff } from "./TerminalLimitHandoff";
import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Terminal } from "@xterm/xterm";
import { WebglAddon } from "@xterm/addon-webgl";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { invoke } from "@tauri-apps/api/core";
import { resolveTheme, useSettingsStore } from "../../stores/settings";
import { useProjectsStore } from "../../stores/projects";
import { translateNow, useT, type TranslationKey } from "../../lib/i18n";
import { errorKey, runtimeErrorCode } from "../../lib/agents/localRuntimes";
import { useExperimental } from "../../lib/experimental";
import { IS_HOST_WINDOWS, IS_MAC } from "../../lib/platform";
import { reportFrontendIssue } from "../../crashReporter";
import { isDetachedPtyId, useTabsStore, type TabKind } from "../../stores/tabs";
import { agentDeliveryTurn, isDialogNavigationInput, isInterruptInput, lastPtyOutputAt, noteAgentResting, noteLiveTurn, notePtyResize, notePtySpawn, noteTurnCutOff, noteUserInput, splitPtyId, useActivityStore } from "../../stores/activity";
import { useAgentTaskStore } from "../../stores/agents/agentTask";
import { noteAgentSubmit } from "../../stores/agents/agentModels";
import { agentLabelOfCmd, dialogOnScreen } from "../../lib/agents/dialogOnScreen";
import { noteDraftInput, noteInput } from "../../lib/agents/promptCount";
import { forgetInputFrom, noteInputFrom } from "../../lib/agents/inputFrom";
import { METRIC, agentPromptLeaf, sub } from "../../lib/usageMetrics";
import { bumpUsage, markAgentActive } from "../../stores/usage";
import { ROOT_SCOPE } from "../../lib/terminal/ptyId";
import {
  onTerminalExit,
  onTerminalOutput,
  onTerminalReady,
  onTerminalReplay,
  type TerminalOutputRange,
} from "../../lib/terminal/terminalBus";
import { noteTerminalSpawnFailed } from "../../lib/terminal/terminalSpawnFailed";
import { clearSessionHostState, reportSessionHostSpawnError } from "../../lib/terminal/sessionHostNotice";
import { clearContainerNotice, reportContainerSpawnError } from "../../lib/terminal/containerSpawnNotice";
import { TERMINAL_MIN_CONTRAST, terminalPalette } from "../../lib/terminal/terminalPalette";
import { hpcGuardRefusal } from "../../lib/remote/hpc/hpcGuard";
import { useHpcGuardStore } from "../../stores/remote/hpc/hpcGuardPrompt";
import { unfencedPlatformRefusal } from "../../lib/agents/agentFence";
import { remoteOnlyRefusal } from "../../lib/projectTabHost";
import { isAiOffRefusal, useAiOff, whenAiOn } from "../../lib/aiSwitch";
import { useUnfencedPlatformStore } from "../../stores/unfencedPlatformPrompt";
import { CSI_U_SHIFT_TAB, FORCE_SELECTION_MODIFIER, SILENT_START_MS, agentMouseDownAction, altArrowWordJump, bufferTail, claimInitialInput, decodeOsc52Clipboard, initialInputForPty, claudeLaunchName, isClaudeCommand, isCodexCommand, isTerminalAutoReply, isTerminalIdentityResponse, isTerminalReport, showsAgentTrustDialog, silentStartNotice, stripTerminalQueries, suppressNativeContextMenu, terminalProgramLabel, type SilentStartNotice } from "../../lib/terminal/terminalControl";
import { registerTerminal, unregisterTerminal } from "../../lib/terminal/terminalRegistry";
// Aliased: the component has its own `copyText` (a link copy with its toast).
import { copyText as writeClipboard, readClipboardText } from "../../lib/terminal/copyText";
import { deliverDrop, insertIntoReader, pasteClipboardImage } from "../../lib/terminal/terminalDrop";
import { isExternalFileDrag, parseDroppedFiles } from "../../lib/files/droppedFiles";
import { clearPtyInput, writePtyInput } from "../../lib/terminal/terminalInput";
import { registerScheduledAgentInput } from "../../lib/agents/scheduledAgentInput";
import { watchTypedLanding } from "../../lib/agents/typedLanded";
import { isOpenCodeTab, openCodeDialogCloseKeys } from "../../../mobile-web/src/terminal/openCodeMini";
import { bufferRows } from "../../../mobile-web/src/terminal/subagentInput";
import { asleepPty, killAsleepPty, parkPty, takeAsleepPty } from "../../lib/terminal/sleepingPtys";
import { terminalSpawnKey, terminalViewKind } from "../../lib/terminal/terminalSpawn";
import type { LoginTarget } from "../../lib/remote/loginTarget";
import { scrollbackRowsFor } from "../../lib/terminal/scrollback";
import { PaneSleepHoldContext } from "../../lib/sleepWhenHidden";
import { wakePhoneHolds } from "../../lib/agents/phoneHolds";
import { confirmFreshSubmit, dropsFreshEnter } from "../../lib/agents/freshSubmit";
import { terminalYieldsChord } from "../../lib/shortcuts/terminalTabChord";
import { terminalChordFor, zoomFor, type ShortcutMap } from "../../lib/shortcuts/shortcuts";
import { copyableSelection, installMouseModeGuard, joinedSelectionText } from "../../lib/terminal/terminalSelection";
import { keySelectHighlight, keySelectRange, keySelectStep, scrollToShow, startKeySelect, type KeySelectState } from "../../lib/terminal/keyboardSelect";
import { findSignInDone, findSignInRequest, findWrappedUrls, type SignInRequest } from "../../lib/terminal/terminalUrls";
import { isAppLink, parseAppLink } from "../../lib/navigation/appLinks";
import { openAppLink } from "../layout/openAppLink";
import { openPathLink, revealInSidePanel, sidePanelRevealOf } from "../../lib/terminal/pathLinks";
import { registerPathLinkProvider } from "../../lib/terminal/pathLinkProvider";
import { usePathLinkContext } from "../../lib/terminal/usePathLinkContext";
import { relativePathWithin } from "../../lib/paths";
import { hintPictureOf, PathLinkHint, type PathLinkHover } from "./PathLinkHint";
import { SIGN_IN_CARD_CLASS, TerminalSignInCard, TerminalSignInDoneCard } from "./TerminalSignInCard";
import { SERVER_CHIPS_CLASS, TerminalServerChips } from "./TerminalServerChips";
import { DEFAULT_PHONE_PORT, isLoopbackServerHost, localPageUrl, forwardedUrl, withoutOwnServers, type ServerUrl } from "../../lib/terminal/serverUrls";
import { watchServers } from "../../lib/terminal/serverWatch";
import { routeLink, tabLocality, type LinkRoute } from "../../lib/terminal/linkRoute";
import { forwardAndOpen, hostLabelOf, projectForwardRows } from "../../lib/remote/portForward";
import { usePortForwardStore } from "../../stores/remote/portForwards";
import { TerminalPromptStrip } from "./TerminalPromptStrip";
import { TerminalReaderView } from "./TerminalReaderView";
import { changesOffered, readerAgent as readerAgentOf, readerOffered } from "../../lib/agents/agentReader";
import {
  publishReaderViewFacts,
  registerReaderViews,
  type ReaderViewId,
} from "../../lib/agents/readerSteering";
import { useAgentReaderStore, useReaderOpen } from "../../stores/agents/agentReader";
import { isDetachedWindow } from "../../stores/detachedContext";
import { usePaneTab } from "../tabs/paneTabContext";
import { TerminalUndoClearCard } from "./TerminalUndoClearCard";
import { TerminalLocalAutoModeCard } from "./TerminalLocalAutoModeCard";
import { TerminalDeadPaneCard } from "./TerminalDeadPaneCard";
import { TerminalMcpStaleCard } from "./TerminalMcpStaleCard";
import { noteMcpStale } from "../../stores/agents/mcpStale";
import { TerminalSessionHostCard } from "./TerminalSessionHostCard";
import { TerminalContainerCard } from "./TerminalContainerCard";
import { TerminalAgentsEmptyCard, agentsEmptyDismissed, dismissAgentsEmpty } from "./TerminalAgentsEmptyCard";
import { buildScaffoldFillPrompt } from "../../lib/projects/scaffold";
import { TerminalVersionCard } from "./TerminalVersionCard";
import { UntestedTag } from "../common/UntestedTag";
import { useDialogs } from "../common/PromptDialogs";
import { noteTypedClear, useAgentClearUndoStore } from "../../stores/agents/agentClearUndo";
import { noteTypedLine, screenAtCursor } from "../../lib/agents/typedClear";
import { isSessionCommand } from "../../lib/agents/prompt/chart";
import { notePromptTrailInput } from "../../stores/agents/promptTrail";
import "@xterm/xterm/css/xterm.css";
import { MOBILE_HOST_KEY, envName, storageKey } from "../../lib/brand";
import { noteCheckpointKey } from "../../lib/agents/checkpoints";
import { useCheckpointsStore } from "../../stores/agents/checkpoints";
import type { AssistantLaunch } from "../../lib/assistant";
import { openExternalUrl, openShownUrl } from "../../lib/externalLinks";

// Hoisted to module scope: keystroke input fires this on every key, so we reuse
// one encoder rather than allocating a `new TextEncoder()` per keystroke. The
// resulting `Uint8Array` is passed straight to `pty_write` (Tauri v2 ships typed
// arrays to a `Vec<u8>` command directly), avoiding the per-key `Array.from`.
const PTY_ENCODER = new TextEncoder();
const PTY_DECODER = new TextDecoder();

/** Rows above the live screen still searched for a sign-in link: a flow that
 *  printed a few lines after the link must not lose its card. */
const SIGN_IN_SCROLLBACK_ROWS = 20;
/** How far above a hovered row a hard-wrapped URL may have started. */
const WRAPPED_URL_LOOKBACK_ROWS = 40;
/** How long a click on a link waits before opening it: a second click in that
 *  time makes it a double-click, which copies the link instead. */
const LINK_OPEN_DELAY_MS = 300;

/** Whether a pane-level mouse event came from the sign-in card or a server
 *  chip, which the terminal's own mouse handling must leave alone. */
function fromSignInCard(e: Event): boolean {
  return e.target instanceof Element && !!e.target.closest(`.${SIGN_IN_CARD_CLASS}, .${SERVER_CHIPS_CLASS}`);
}

interface PtyScrollback {
  data: string;
  startOffset: number;
  endOffset: number;
  /** The program ended (a wake's read: it ended while the pane slept). */
  exited?: boolean;
}

/** A failed spawn's line in the pane: for a project that lives only on its
 *  host, the translated refusal (`remoteOnlyRefusal`, never the backend's raw
 *  text), else the error as it came, in red. */
function spawnErrorNote(err: unknown): string {
  const hostOnly = remoteOnlyRefusal(err);
  if (hostOnly) return `\r\n\x1b[33m[${hostOnly}]\x1b[0m\r\n`;
  // A model tab's refusal (`local_runtime_*`, e.g. a tab on its machine's own
  // server whose runtime is gone or whose machine runs Windows), worded.
  const runtime = runtimeErrorCode(err).startsWith("local_runtime_") ? errorKey(err) : null;
  if (runtime) return `\r\n\x1b[33m[${translateNow(runtime)}]\x1b[0m\r\n`;
  return `\r\n\x1b[31m[spawn error: ${err}]\x1b[0m\r\n`;
}

/** `TerminalSpawnInputs.hostRuntime`: an agent tab on its machine's model server. */
type HostRuntimeSpawn = { runtimeId: string; driver: string; model: string };

/** The spawn's `host_runtime` (snake case, as `PtyOptions` takes it), from the
 *  prop's JSON key; nothing for a tab without one. */
function hostRuntimeOpts(key: string): { host_runtime?: { runtime_id: string; driver: string; model: string } } {
  const spec = JSON.parse(key) as HostRuntimeSpawn | null;
  return spec ? { host_runtime: { runtime_id: spec.runtimeId, driver: spec.driver, model: spec.model } } : {};
}

/** Keep only bytes newer than an atomic backend scrollback snapshot. */
export function outputAfterScrollback(
  data: string,
  range: TerminalOutputRange | undefined,
  snapshotEnd: number | undefined,
): string {
  if (!range || snapshotEnd === undefined) return data;
  if (range.endOffset <= snapshotEnd) return "";
  if (range.startOffset >= snapshotEnd) return data;
  const cut = snapshotEnd - range.startOffset;
  return PTY_DECODER.decode(PTY_ENCODER.encode(data).slice(cut));
}

interface Props {
  id: string;
  cmd: string;
  args?: string[];
  env?: Record<string, string>;
  initialInput?: string;
  // A login terminal (`lib/remote/loginTarget`): the backend runs this ssh/OpenVPN
  // login as the PTY's own program and ignores `cmd`/`args`/`env`/`cwd`. Only such
  // a PTY, while the login runs, accepts a pasted saved credential.
  login?: LoginTarget | null;
  cwd: string;
  // When true, never run this tab over ssh even for remote projects (e.g.
  // locally-bound Ollama agents). Forwarded to the backend spawn.
  localOnly?: boolean;
  // When true, run this (agent) tab inside a Docker sandbox that mounts only the
  // project dir. Set only for agent tabs of a sandbox-enabled local project.
  sandbox?: boolean;
  // The owning project's id for a project-scope tab (null/undefined for the root
  // scope and connection terminals). Forwarded to the backend spawn so it can
  // detect remoteness explicitly (resolve the project's RemoteSpec) instead of
  // sniffing the cwd. Harmless for local projects — they resolve to no remote.
  projectId?: string | null;
  // Which of the project's remote hosts this tab runs on (multi-host remote,
  // `docs/multi_host_remote_plan.md`): "primary" / undefined for the primary
  // remote, a worker id for a `host:<id>` locality. Forwarded to the backend so
  // it resolves the right worker's RemoteSpec. Ignored for local projects/tabs.
  remoteHostId?: string | null;
  // Persistent remote sessions (TODO #85): the stable tmux session name to spawn-
  // or-attach this remote spawn into, so the run survives an SSH drop / relaunch.
  // Set only for remote shell/script tabs of a persist-enabled project. No-op locally.
  tmuxSession?: string | null;
  // Attach this tab to an existing named tmux session instead of spawning one
  // (TODO #85 Sessions view). Takes precedence over `tmuxSession`. No-op locally.
  tmuxAttach?: string | null;
  /** Host-bound marker id (#150) — see `lib/remote/hostBound.ts`. */
  hostBoundUid?: string | null;
  /** The saved runtime other than Ollama this local-model tab runs on (`TabEntry.localRuntime`). */
  localRuntime?: string | null;
  /** The user started this tab by hand (`TabEntry.userStarted`): sent as
   *  `PtyOptions.user_started`, so a runtime on a connected machine may open its
   *  tunnel for this spawn. Not a spawn dependency. */
  userStarted?: boolean;
  /** An agent tab on the model server of the machine it runs on
   *  (`TabEntry.hostModel`): sent as `PtyOptions.host_runtime`, ids only. */
  hostRuntime?: HostRuntimeSpawn | null;
  /** The root console's Host session: spawned unfenced in Tabtivity's `host`
   *  home (`PtyOptions.host_session`). Honoured by the backend only with no
   *  project id. */
  hostSession?: boolean;
  /** The tab's login-or-key pick (`TabEntry.apiKey`); null leaves it to the
   *  Manage CLIs switch. */
  apiKey?: boolean | null;
  /** A Tabby chat's launch (`PtyOptions.assistant`): the backend builds the
   *  argv from it and ignores `cmd`/`args`/`env` but the `TAB_UID` in `env`. */
  assistant?: AssistantLaunch | null;
  // Whether this pane is laid out on screen (single-mode active tab, or any
  // pane in grid mode). Drives display + xterm fit.
  visible: boolean;
  // Whether this pane holds keyboard focus / shows the active highlight.
  focused: boolean;
  // #42: ATTACH-ONLY mode for the detached subwindow. The detached window opens
  // a SECOND TerminalView for the SAME PTY id (output is broadcast via app.emit,
  // so it just also receives the stream). It must NOT spawn the PTY (that would
  // kill+respawn the live one, destroying scrollback) and must NOT kill it on
  // unmount (the main window's still-mounted pane owns the PTY lifetime). Such a
  // terminal opens blank and only shows output produced AFTER it attached.
  attachOnly?: boolean;
  // When true (agent tabs), the pane is font-zoomable: Ctrl+wheel and
  // Ctrl +/-/0 scale the font, with the level shared across all agent panes.
  zoomable?: boolean;
  // When true, do NOT kill the PTY when this view unmounts. Used by the
  // non-headless connection terminals embedded in the project dialog: the
  // OpenVPN/SSH login they run must outlive the dialog (the new project relies
  // on the tunnel/master being up), so closing the dialog leaves the PTY
  // running rather than tearing the connection down. This view owns the PTY
  // (it spawns it, unlike `attachOnly`), it just declines to reap it on unmount.
  persistOnUnmount?: boolean;
  /** The tab-store kind. Threaded explicitly so custom/local agent launchers
   * receive the restriction even when their command name is not recognisable. */
  kind?: TabKind;
  /** Stable local-only target id for per-tab scheduled prompts. */
  scheduleTargetId?: string;
  /** Registers the pane's prompt input under this id instead, and sends no
   *  schedule target to the backend: a Tabby chat (`assistantPromptTarget`). */
  promptTargetId?: string;
  /** Bumped to respawn the PTY in place (`relaunchTabInScope`). */
  relaunchSeq?: number;
  /** Show the Reader always, without its on/off toggle (the Tabby overlay's
   *  chats). Not the per-CLI preference: that one is left as it is. */
  readerAlways?: boolean;
  /** With `readerAlways`, the CLI's own screen instead of the Reader: the
   *  Tabby head's Terminal switch, to answer or fix what the chat cannot. */
  readerHidden?: boolean;
}

function terminalTheme(scheme: string | undefined) {
  // "system" never reaches the CSS unresolved (stores/settings.applyTheme
  // resolves it against the OS preference) and must not reach this mapping
  // unresolved either — the terminal is the largest surface in the window, and
  // an unrecognized scheme here would silently paint the fancy_dark palette
  // inside a light window. (An OS flip while the app is open re-themes the
  // window live but an open terminal only on its next theme write — accepted.)
  return terminalPalette(scheme ? resolveTheme(scheme) : scheme);
}

// While a pane is hidden its PTY output is buffered instead of written into
// xterm — before the first open because xterm has no renderer to write into,
// and for every hidden spell after it because a `display: none` pane still
// pays full escape-sequence parsing + render scheduling per chunk. With many
// parallel agent tabs streaming (Tabtivity's normal shape) that made background
// tabs the renderer's biggest standing cost. The buffer flushes when the pane
// is next shown. Cap the retained text so a chatty background agent can't
// grow this without bound; xterm trims to its own scrollback on flush anyway.
// A capped catch-up does NOT converge on the current frame by itself (Claude
// Code redraws only changed cells): the pane asks for a repaint after it
// (`catchUpLost`).
const PENDING_OUTPUT_CAP = 1_000_000;

/** How long a lost catch-up's width nudge holds before the true width goes
 *  back (`nudgeRepaint`). The program reads its size when it handles the
 *  SIGWINCH, and Node compares that with the size it last knew: if the
 *  restoring resize lands first it sees no change and draws nothing. */
const LOST_CATCH_UP_REPAINT_MS = 300;

/** Trailing delay before a refit's new size reaches the PTY (see `doFit`). */
const PTY_RESIZE_DEBOUNCE_MS = 80;

/** How long an OPEN pane must stay hidden before its renderer addon is
 *  released. The WebGL renderer holds a GL context (plus its glyph atlas and
 *  full-pane canvas) that the browser evicts once too many are live, and every
 *  tab of every open project stays mounted, so a session with several
 *  projects carried that for every terminal ever shown. Releasing the addon
 *  leaves xterm's paused DOM renderer in place; the buffer, scrollback,
 *  selection and PTY are untouched, and the addon is re-loaded the moment the
 *  pane is shown again (the same swap a WebGL context loss or the renderer
 *  flag already performs). The delay keeps ordinary tab flipping from paying
 *  the re-load. A pane on the DOM renderer has no addon to release. */
export const RENDERER_RELEASE_MS = 60_000;

/** How many lost WebGL contexts a pane recovers from. WebKit keeps 16 live and
 *  evicts the oldest, even the pane in view (measured on 2.52.6: 24 panes, 8
 *  lost), so a loss is usually not a broken GPU. The cap is for the driver that
 *  really does reset on every load. Turning the flag off clears the count. */
export const WEBGL_LOSS_RETRIES = 3;

// Agent-terminal zoom. Agent TUIs (Claude, Codex, …) render dense layouts, so
// zoomable agent panes let the user scale the font with Ctrl+wheel / Ctrl +/-/0.
// The chosen size is a single global preference (one knob for every agent pane),
// persisted in localStorage — mirrors the view-pref pattern used by FileTree /
// GitHistory — and broadcast on a window event so all open agent panes restyle
// live, not just the one being scrolled. Non-agent shells keep the fixed default.
const AGENT_FONT_KEY = storageKey("agentTermFontSize");
const AGENT_ZOOM_EVENT = "app-agent-zoom";
const DEFAULT_FONT_SIZE = 13;
const MIN_FONT_SIZE = 8;
const MAX_FONT_SIZE = 32;
/** How long a tab must have been quiet before a scheduled prompt may be typed
 *  into it. Shared by the local arming and the digest-backed fallback below so
 *  a hidden pane is held to the same cushion as a visible one. */
const SCHEDULED_SETTLE_MS = 1200;
/** How long after an agent tab's auto-typed line is submitted the keystrokes
 *  held back meanwhile are replayed — a beat for the TUI to clear its box. */
const HELD_INPUT_FLUSH_MS = 300;
/** Longest an agent tab holds the user's keystrokes back waiting to type its
 *  launch line (boot wait is capped at 5 s after ready; this covers a slow
 *  spawn too). Past it the hold lifts and what was held is dropped. */
const HOLD_INPUT_MAX_MS = 15000;

function clampFontSize(n: number): number {
  return Math.max(MIN_FONT_SIZE, Math.min(MAX_FONT_SIZE, Math.round(n)));
}

function readAgentFontSize(): number {
  try {
    const raw = localStorage.getItem(AGENT_FONT_KEY);
    if (raw) return clampFontSize(parseInt(raw, 10) || DEFAULT_FONT_SIZE);
  } catch {
    /* ignore storage failures */
  }
  return DEFAULT_FONT_SIZE;
}

/** Remove the xterm elements from a pane container, and only those. The pane's
 *  cards (sign-in, undo clear, version drift, key-select legend) are React
 *  portals into the same node: removing one behind React's back makes React's
 *  own removal throw `NotFoundError` when the card later unmounts — on a tab
 *  close that aborts the whole window's tree (a black main window). */
function sweepXtermElements(container: HTMLElement) {
  for (const el of Array.from(container.children)) {
    if (el.classList.contains("xterm")) el.remove();
  }
}

export function TerminalView({ id, cmd, args = [], env = {}, initialInput, login = null, cwd, localOnly = false, sandbox = false, projectId = null, remoteHostId = null, tmuxSession = null, tmuxAttach = null, hostBoundUid = null, localRuntime = null, userStarted = false, hostRuntime = null, hostSession = false, apiKey = null, assistant = null, visible, focused, attachOnly = false, zoomable = false, persistOnUnmount = false, kind: declaredKind, scheduleTargetId, promptTargetId, relaunchSeq = 0, readerAlways = false, readerHidden = false }: Props) {
  // The id the pane's prompt input is registered under (scheduler, Reader).
  const inputTargetId = promptTargetId ?? scheduleTargetId;
  const viewerId = useRef(crypto.randomUUID()).current;
  const viewerUpdateSeq = useRef(0);
  const colorScheme = useSettingsStore((s) => s.settings?.color_scheme);
  const containerRef = useRef<HTMLDivElement>(null);
  // The pane's element for the overlays drawn into it (Reader, cards), as
  // state: a ref read while rendering is null on the first render, and a pane
  // nothing re-renders afterwards (a new Claude tab, its session id fixed at
  // spawn) would open on its terminal although its CLI's choice is the Reader.
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  useLayoutEffect(() => setHost(containerRef.current), []);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const unlistenOutput = useRef<(() => void) | null>(null);
  const unlistenReplay = useRef<(() => void) | null>(null);
  const unlistenReady = useRef<(() => void) | null>(null);
  const unlistenExit = useRef<(() => void) | null>(null);
  const initialInputSent = useRef(false);
  const initialInputPending = useRef(false);
  const initialEnterTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const openWatchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const silentStartTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const firstOutputAt = useRef<number | null>(null);
  // When the PTY's size last changed (`noteFit`). An auto-typed command line
  // waits for it to settle: bash redraws its line on SIGWINCH from the OLD width
  // while xterm has already reflowed the wrapped text, so a long command typed
  // just before the open-time refits is left on screen twice.
  const ptySizeAt = useRef({ cols: 0, rows: 0, at: 0 });
  const noteFit = (cols: number, rows: number) => {
    const last = ptySizeAt.current;
    if (last.cols !== cols || last.rows !== rows) ptySizeAt.current = { cols, rows, at: Date.now() };
  };
  const scheduledReady = useRef(false);
  const terminalReadySeen = useRef(false);
  const scheduledSettleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // xterm crashes if opened/written into a zero-size or display:none element
  // (its renderer never initializes, so syncScrollArea dereferences undefined).
  // Panes start hidden — and even the active pane is display:none until its rect
  // is measured — so we defer term.open()/fit() until the container has a layout
  // box, buffering PTY output until then. `doFitRef` lets the visibility effect
  // reach the open/fit logic that lives in the mount effect's scope.
  const openedRef = useRef(false);
  const pendingOutput = useRef("");
  const doFitRef = useRef<(() => void) | null>(null);
  // Renderer hibernation (see RENDERER_RELEASE_MS): the `visible` effect's way
  // into the mount effect's renderer manager.
  const rendererVisibilityRef = useRef<((visible: boolean) => void) | null>(null);
  const visibleRef = useRef(visible);
  // Announcement text for an accepted OSC 52 clipboard write, held in a ref because
  // the OSC handler is registered once inside the setup effect (see below).
  const t = useT();
  const clipboardNoticeRef = useRef(t("terminal.clipboardSetByProgram"));
  clipboardNoticeRef.current = t("terminal.clipboardSetByProgram");
  // What a user-made copy announces itself with (see `copyToClipboard` in the
  // mount effect). Under an agent TUI the highlight a drag leaves is wiped by
  // the program's next repaint within milliseconds, so without a word from the
  // app the copy looks like nothing happened — and Ctrl+Shift+C never showed
  // anything at all.
  const copiedNoticeRef = useRef<(text: string) => string>(() => "");
  copiedNoticeRef.current = (text) => {
    const lines = text.split("\n").length;
    return lines > 1 ? t("terminal.copiedLines", { n: lines }) : t("terminal.copiedChars", { n: text.length });
  };
  // What a tab still blank SILENT_START_MS after its launch says (see the timer
  // armed beside the spawn below); a ref for the same reason as the two above.
  const silentStartTextRef = useRef<(kind: SilentStartNotice, program: string) => string>(() => "");
  silentStartTextRef.current = (kind, program) =>
    t(kind === "pending" ? "terminal.silentStartPending" : "terminal.silentStartNoOutput", {
      program: program || t("terminal.silentStartShell"),
      s: SILENT_START_MS / 1000,
    });
  // What the pane says when the Windows "full rights" acceptance was declined.
  const unfencedDeclinedTextRef = useRef<() => string>(() => "");
  unfencedDeclinedTextRef.current = () => t("unfencedPlatform.declined");
  // The AI switch: an agent pane says, the whole time AI is off, that what is
  // typed does not reach it (the backend drops it, `pty_write`).
  const aiOff = useAiOff();
  const aiOffWaitingTextRef = useRef<() => string>(() => "");
  aiOffWaitingTextRef.current = () => t("terminal.aiOff.waiting");
  // A clicked link never opens straight away: the user confirms the exact URL
  // first (`openExternalUrl`, the app-wide ask), since anything a program
  // prints can be a link.
  const { dialogs, confirmAction } = useDialogs();

  // Where this tab's program runs, from its explicit props and its project —
  // never from the cwd. A loopback link or server chip means the tab's own
  // loopback: forwarded for a remote host, refused for a container, opened as
  // is for a local tab (`lib/terminal/linkRoute`).
  // The two facts locality needs, as scalars. Selecting the whole entry
  // re-rendered every terminal of a project — hidden ones included — whenever
  // an unrelated field of it moved, and each project switch flips `status` on
  // two entries. `null` = no such project; the worker ids ride as one string.
  const projectRemote = useProjectsStore((s) => {
    const entry = projectId ? s.projects.find((p) => p.id === projectId) : undefined;
    return entry ? !!entry.remote : null;
  });
  const projectWorkerIds = useProjectsStore((s) => {
    const entry = projectId ? s.projects.find((p) => p.id === projectId) : undefined;
    return (entry?.compute_hosts ?? []).map((h) => h.id).join("\n");
  });
  const locality = tabLocality({
    projectId,
    localOnly,
    sandbox,
    remoteHostId,
    login: !!login,
    hostSession,
    project:
      projectRemote === null
        ? null
        : { remote: projectRemote, workerIds: projectWorkerIds ? projectWorkerIds.split("\n") : [] },
  });
  const localityRef = useRef(locality);
  localityRef.current = locality;
  const toast = (text: string) => useProjectsStore.setState({ switchToast: text });
  // Forward a remote server (confirmed once per session, naming both ends) and
  // open it in the system browser. Read through a ref by the link handlers.
  const forwardServerRef = useRef<(forward: Extract<LinkRoute, { forward: unknown }>["forward"], open: boolean, viaLink?: boolean) => Promise<number | null>>(
    () => Promise.resolve(null),
  );
  forwardServerRef.current = (forward, open, viaLink = false) => {
    const projectEntry = projectId
      ? useProjectsStore.getState().projects.find((p) => p.id === projectId)
      : undefined;
    const hostLabel = hostLabelOf(projectEntry, forward.hostId);
    const loopback = isLoopbackServerHost(forward.remoteHost);
    return forwardAndOpen({
      target: { projectId: forward.projectId, hostId: forward.hostId, remoteHost: forward.remoteHost, remotePort: forward.remotePort },
      page: forward,
      tabUid: id,
      open,
      notify: toast,
      onForwarded: () => void usePortForwardStore.getState().refresh(),
      confirm: () =>
        confirmAction({
          title: (
            <>
              {t("portForward.confirm.title")}
              <UntestedTag id="remote.portForward" />
              {viaLink && <UntestedTag id="terminal.remoteLoopbackLink" />}
            </>
          ),
          body: (
            <>
              {loopback
                ? t("portForward.confirm.bodyLoopback", { port: forward.remotePort, host: hostLabel })
                : t("portForward.confirm.bodyNamed", { port: forward.remotePort, remoteHost: forward.remoteHost, host: hostLabel })}
              <span style={{ display: "block", marginTop: 8 }}>{t("portForward.confirm.note")}</span>
            </>
          ),
          confirmLabel: t("portForward.confirm.confirm"),
        }),
    });
  };
  // One entry for every clicked link: the OAuth-style confirmation for an
  // ordinary page, the forward for a remote tab's own server, a message where
  // a container's loopback cannot be reached yet.
  const openLinkRef = useRef<(url: string) => Promise<void>>(() => Promise.resolve());
  openLinkRef.current = async (url) => {
    if (isAppLink(url)) {
      const target = parseAppLink(url);
      try {
        if (!target || !await openAppLink(target)) toast(t("appLink.unavailable"));
      } catch {
        toast(t("appLink.unavailable"));
      }
      return;
    }
    const route = routeLink(url, localityRef.current);
    if (route === "unsupported") {
      toast(t("terminal.remoteLoopback.unsupported"));
      return;
    }
    if (route !== "external") {
      await forwardServerRef.current(route.forward, true, true);
      return;
    }
    await openExternalUrl(url, t("terminal.openLink.body"));
  };

  // The local servers the program printed (`watchServers`), and the ones whose
  // chip the user closed.
  const [servers, setServers] = useState<ServerUrl[]>([]);
  const [dismissedServers, setDismissedServers] = useState<string[]>([]);
  const forwardRows = usePortForwardStore((s) => s.rows);
  // The phone server's port: on this machine it is Tabtivity, never a server chip.
  const phonePort = useSettingsStore((s) => s.settings?.[MOBILE_HOST_KEY]?.port ?? DEFAULT_PHONE_PORT);

  // The sign-in link the program on screen is waiting on (see
  // `TerminalSignInCard`), and the links the user already closed the card for.
  const [signIn, setSignIn] = useState<SignInRequest | null>(null);
  // The program said that sign-in went through (`TerminalSignInDoneCard`);
  // looked for only once a sign-in link was up in this pane.
  const [signInDone, setSignInDone] = useState<{ pressEnter: boolean } | null>(null);
  const signInWatched = useRef(false);
  // The session in this pane was just cleared: offer to take it back.
  const undoClearOffered = useAgentClearUndoStore((state) => !!state.cleared[id]);
  // The project's AGENTS.md still holds no guidance: offer the one-time fill card.
  const [agentsEmpty, setAgentsEmpty] = useState(false);
  const agentsEmptyProbed = useRef<string | null>(null);
  // Over the Reader, only once it has let go of the cleared chat (its mark).
  const readerCleared = useAgentClearUndoStore((state) => state.marks[id] !== undefined);
  const dismissedSignIns = useRef(new Set<string>());
  const signInCopiedRef = useRef(t("terminal.signIn.copied"));
  signInCopiedRef.current = t("terminal.signIn.copied");
  const linkCopiedRef = useRef(t("terminal.linkCopied"));
  linkCopiedRef.current = t("terminal.linkCopied");
  // What a copy the clipboard refused says — a copy must never fail silently,
  // or the user pastes the old contents and learns nothing.
  const copyFailedRef = useRef(t("terminal.copyFailed"));
  copyFailedRef.current = t("terminal.copyFailed");
  // Keyboard select (Ctrl+Shift+X) is on: shows its key legend over the pane.
  const [keySelecting, setKeySelecting] = useState(false);

  // Path links (`lib/terminal/pathLinks`), read by the link provider through
  // a ref: it lives in the spawn effect, which must not respawn on a settings
  // or project change.
  const pathLinkContext = usePathLinkContext(projectId, cwd, localOnly);
  const pathLinkContextRef = useRef(pathLinkContext);
  pathLinkContextRef.current = pathLinkContext;
  const tRef = useRef(t);
  tRef.current = t;
  const [pathHover, setPathHover] = useState<PathLinkHover | null>(null);

  const focusedRef = useRef(focused);
  visibleRef.current = visible;
  focusedRef.current = focused;
  // The pane layer's sleep holds (§5.3), read from inside the spawn effect: a
  // launch in flight keeps the pane awake (see `holdForSpawn` there).
  const sleepHold = useContext(PaneSleepHoldContext);
  const sleepHoldRef = useRef(sleepHold);
  sleepHoldRef.current = sleepHold;
  const [spawnHoldToken] = useState(() => ({}));
  // The live colour scheme, readable from inside the spawn effect without being
  // one of its deps — that effect owns the PTY, so listing `colorScheme` there
  // would respawn every terminal on a theme change. `tryOpen` reads it to adopt
  // whatever the scheme became while the pane was still closed.
  const colorSchemeRef = useRef(colorScheme);
  colorSchemeRef.current = colorScheme;
  // Same bargain for the renderer choice: the flag must not be a dep of the
  // spawn effect (a settings flip must never respawn a PTY), and settings load
  // asynchronously, so the first panes of a session open before the flag is
  // even known. `applyRendererRef` lets the flag effect below re-pick the
  // renderer of an already-open terminal in place.
  const webglWanted = useExperimental("terminal_webgl");
  const webglWantedRef = useRef(webglWanted);
  webglWantedRef.current = webglWanted;
  const applyRendererRef = useRef<((wantWebgl: boolean) => void) | null>(null);
  // The scrollback cap (`lib/terminal/scrollback`): the shell setting, or the
  // agents' constant. Same bargain as the renderer flag — read through a ref
  // when the xterm is built, applied live by its own effect below, and never a
  // spawn input (`terminalSpawnKey`): changing it must not respawn or wake a
  // program.
  // `paneKind` is the spawn effect's own reading of the tab kind (one helper,
  // see there).
  const paneKind: TabKind = terminalViewKind({ kind: declaredKind, cmd, env });
  const shellScrollbackSetting = useSettingsStore((s) => s.settings?.shell_scrollback_rows);
  const scrollbackRows = scrollbackRowsFor(paneKind, shellScrollbackSetting);
  const scrollbackRowsRef = useRef(scrollbackRows);
  scrollbackRowsRef.current = scrollbackRows;
  const argsKey = JSON.stringify(args);
  const envKey = JSON.stringify(env);
  // By value, like args/env: a caller rebuilding the same target each render
  // must not respawn the login.
  const loginKey = JSON.stringify(login);
  const assistantKey = JSON.stringify(assistant);
  const hostRuntimeKey = JSON.stringify(hostRuntime);

  useEffect(() => {
    if (!containerRef.current) return;
    let cancelled = false;
    // Sleeping tabs (performance plan §5.3; `lib/terminal/sleepingPtys`). This
    // pane may be mounting on WAKE: its predecessor was unmounted while hidden
    // and left the PTY running. With the spawn identity unchanged it takes
    // that PTY over through the attach path below (register, catch-up tail,
    // live stream) and never spawns; a changed identity (relaunched, container
    // toggled while asleep) respawns, as this effect re-running would have.
    // Only read here — the entry is taken in `setupAndSpawn`, after Strict
    // Mode's synthetic cleanup, which therefore still sees the PTY parked.
    const spawnKey = attachOnly
      ? null
      : terminalSpawnKey({ id, cmd, args, env, initialInput, login: JSON.parse(loginKey) as LoginTarget | null, cwd, localOnly, projectId, remoteHostId, sandbox, tmuxSession, tmuxAttach, hostBoundUid, localRuntime, hostRuntime: JSON.parse(hostRuntimeKey) as HostRuntimeSpawn | null, hostSession, apiKey, assistant: JSON.parse(assistantKey) as AssistantLaunch | null, kind: declaredKind, scheduleTargetId, relaunchSeq, zoomable });
    // Ends a spawn waiting on the AI switch when this lifecycle does.
    const aiWait = new AbortController();
    const parked = attachOnly ? undefined : asleepPty(id);
    const waking = !!parked && parked.spawnKey !== null && parked.spawnKey === spawnKey;
    // This lifecycle runs (spawned) or took over the PTY: only then does its
    // pane's sleep park it rather than leave it to the next owner.
    let ownsPty = false;
    // The program was launched long ago: its initial line was typed then.
    initialInputSent.current = waking;
    initialInputPending.current = !!initialInput && !waking;
    scheduledReady.current = false;
    terminalReadySeen.current = waking && !!parked?.ready;
    if (waking) firstOutputAt.current = parked?.firstOutputAt ?? null;

    // The xterm is built on the pane's first show (`buildTerm`, from
    // `tryOpen`), not at mount: every tab of every active project mounts at
    // launch and most are hidden, and each `new Terminal` is a parser, a
    // buffer and a dozen services nobody reads until the pane is seen. Output
    // before then goes to `pendingOutput` — a string, exactly as for a hidden
    // pane — and everything registered on the terminal (`onBuild`) runs the
    // moment it exists. The PTY spawn below is NOT deferred: the phone may
    // tmux-start a listed tab first, so the desktop's spawn order stays as it
    // is (performance plan §5.2).
    let term: Terminal | null = null;
    /** Registrations on the terminal, run in order once it is built. */
    const onBuild: Array<(term: Terminal) => void> = [];
    /** What they hand back, disposed before the terminal itself. */
    const termDisposables: Array<{ dispose(): void }> = [];
    const buildTerm = (): Terminal => {
      if (term) return term;
      const built = new Terminal({
        scrollback: scrollbackRowsRef.current,
        allowProposedApi: false,
        // macOS reads Option+click, and only Option+click, as "select even though
        // the program has grabbed the mouse" (see FORCE_SELECTION_MODIFIER) — and
        // only while this option is on. Off, an agent pane on a Mac would have no
        // way at all to select the agent's output back out of a mouse-driven TUI.
        macOptionClickForcesSelection: true,
        cursorBlink: true,
        fontSize: zoomable ? readAgentFontSize() : DEFAULT_FONT_SIZE,
        // 'JetBrains Mono Variable' is bundled (fontsource, imported in main.tsx)
        // so it's always available; the rest of the stack is the fallback for a
        // renderer that can't load it — Consolas/Cascadia Mono are the guaranteed
        // Windows monospace fonts, kept ahead of the generic fallback so the
        // terminal isn't a bitmap font there.
        fontFamily:
          "'JetBrains Mono Variable', 'JetBrains Mono', 'Fira Code', 'Cascadia Code', 'Cascadia Mono', Consolas, Menlo, monospace",
        theme: terminalTheme(colorSchemeRef.current),
        minimumContrastRatio: TERMINAL_MIN_CONTRAST,
        // Under ConPTY the OS repaints wrapped lines itself on a resize; without
        // this xterm reflows them too and the output duplicates or garbles. The
        // build number only has to be past the ConPTY reflow fix (Windows 11).
        ...(IS_HOST_WINDOWS ? { windowsPty: { backend: "conpty" as const, buildNumber: 22621 } } : {}),
      });
      const fit = new FitAddon();
      built.loadAddon(fit);
      term = built;
      termRef.current = built;
      fitRef.current = fit;
      for (const register of onBuild) register(built);
      // Last, so a registry watcher (the Reader) finds a terminal ready to read.
      registerTerminal(id, built);
      return built;
    };
    // A click on a link opens it once the double-click window has passed; a
    // double-click copies it instead (see `onMouseDownCapture`, which takes the
    // second press away from xterm and from the agent pane's paste). xterm
    // activates a link on each release, so the double-click's second release
    // (`detail` 2) is ignored here. The hovered link is tracked because the
    // second press has to know it is on one before xterm sees it. Opening
    // always asks first (`openExternalUrl`).
    let hoveredLink: string | null = null;
    let linkOpenTimer: ReturnType<typeof setTimeout> | null = null;
    const cancelLinkOpen = () => {
      if (linkOpenTimer) clearTimeout(linkOpenTimer);
      linkOpenTimer = null;
    };
    const activateLink = (event: MouseEvent, url: string) => {
      if (event.detail > 1) return;
      cancelLinkOpen();
      linkOpenTimer = setTimeout(() => {
        linkOpenTimer = null;
        void openLinkRef.current(url).catch(() => {});
      }, LINK_OPEN_DELAY_MS);
    };
    const linkHover = {
      hover: (_e: MouseEvent, url: string) => {
        hoveredLink = url;
      },
      leave: () => {
        hoveredLink = null;
      },
    };
    onBuild.push((term) => {
      const links = new WebLinksAddon(activateLink, linkHover);
      // A URL an agent CLI cut across rows with hard newlines (a sign-in link,
      // above all) is one link on every row it covers, opened whole. Registered
      // before the web-links addon because the first provider with a link at the
      // cell wins. It also recognizes single-row internal navigation URLs.
      termDisposables.push(term.registerLinkProvider({
        provideLinks(row, reply) {
          const buf = term.buffer.active;
          const y = row - 1;
          const hits = findWrappedUrls((n) => buf.getLine(n), term.cols, y - WRAPPED_URL_LOOKBACK_ROWS, y).filter(
            (u) => u.start.y <= y && u.end.y >= y,
          );
          if (!hits.length) return reply(undefined);
          reply(
            hits.map((u) => ({
              range: { start: { x: u.start.x + 1, y: u.start.y + 1 }, end: { x: u.end.x, y: u.end.y + 1 } },
              text: u.url,
              activate: activateLink,
              hover: (e: MouseEvent) => linkHover.hover(e, u.url),
              leave: linkHover.leave,
            })),
          );
        },
      }));
      // A file path the program printed opens the file's tab, on the same click
      // (after the double-click window) — no question first, since it only ever
      // opens an in-app viewer of a file inside the tab's folder or project; a
      // double-click copies it, like a URL. Ctrl (⌘) + click shows it in the
      // side panel's file tree — where that panel cannot (a popout, a path
      // outside the project), in a new subwindow.
      termDisposables.push(registerPathLinkProvider(term, () => pathLinkContextRef.current, {
        activate: (event, entry, at) => {
          if (event.detail > 1) return;
          cancelLinkOpen();
          setPathHover(null);
          const newSubwindow = event.ctrlKey || event.metaKey;
          linkOpenTimer = setTimeout(() => {
            linkOpenTimer = null;
            const ctx = pathLinkContextRef.current;
            const owner = splitPtyId(id);
            const linkScope = owner?.scope ?? ROOT_SCOPE;
            if (newSubwindow && revealInSidePanel(entry, { scope: linkScope, projectId, projectDir: ctx.projectDir })) return;
            openPathLink(entry, at, {
              scope: linkScope, projectId, projectDir: ctx.projectDir, cwd, disabled: ctx.disabled,
              t: tRef.current, newSubwindow, fromTab: owner?.key,
            });
          }, LINK_OPEN_DELAY_MS);
        },
        hover: (event, entry, at, text) => {
          hoveredLink = text;
          const ctx = pathLinkContextRef.current;
          const name = relativePathWithin(ctx.projectDir || cwd, entry.path) || entry.path;
          const sidePanel = sidePanelRevealOf(entry, { scope: splitPtyId(id)?.scope ?? ROOT_SCOPE, projectId, projectDir: ctx.projectDir }) !== null;
          // A local project routes the picture's read; elsewhere it is a plain local read.
          const picture = hintPictureOf(entry, ctx.projectDir ? projectId ?? null : null);
          setPathHover({ left: event.clientX, top: event.clientY - 4, name, line: at.line, isDir: entry.is_dir, sidePanel, picture });
        },
        leave: () => {
          hoveredLink = null;
          setPathHover(null);
        },
      }));
      // OSC 8 hyperlinks (a link whose text is not its URL) take the same path;
      // xterm's own handler would ask with a native box and `window.open` it.
      term.options.linkHandler = { activate: activateLink, hover: linkHover.hover, leave: linkHover.leave };
      term.loadAddon(links);
    });

    // Watch the screen for a sign-in link (`findSignInRequest`) and show the
    // card while one is up. Only parsed output triggers a look — a hidden pane
    // parses nothing (see `writeTerm`) and catches up when shown — and the look
    // is coalesced so a streaming agent costs one scan per 300 ms at most. The
    // card goes away with the link: a login that succeeded redraws the screen,
    // and the program's "signed in" brings the success card in its place.
    setSignIn(null);
    setSignInDone(null);
    signInWatched.current = false;
    let signInScanTimer: ReturnType<typeof setTimeout> | null = null;
    onBuild.push((term) => {
      const scanForSignIn = () => {
        signInScanTimer = null;
        const buf = term.buffer.active;
        const found = findSignInRequest(
          (n) => buf.getLine(n),
          term.cols,
          buf.baseY - SIGN_IN_SCROLLBACK_ROWS,
          buf.baseY + term.rows - 1,
        );
        const next = found && !dismissedSignIns.current.has(found.url) ? found : null;
        setSignIn((prev) =>
          prev?.url === next?.url && prev?.wantsCode === next?.wantsCode ? prev : next,
        );
        // A link counts even once its card was closed: sending the code closes it.
        if (found) {
          signInWatched.current = true;
          setSignInDone(null);
          return;
        }
        const done = findSignInDone((n) => buf.getLine(n), buf.baseY, buf.baseY + term.rows - 1);
        if (done && signInWatched.current) {
          signInWatched.current = false;
          setSignInDone(done);
        } else if (!done) {
          // Enter was pressed in the terminal and the program moved on.
          setSignInDone((prev) => (prev?.pressEnter ? null : prev));
        }
      };
      termDisposables.push(term.onWriteParsed(() => {
        signInScanTimer ??= setTimeout(scanForSignIn, 300);
      }));
    });

    // Local servers the program printed (JupyterLab, Vite, TensorBoard, …): a
    // chip per server, from the same coalesced parse tick as the sign-in scan.
    setServers([]);
    onBuild.push((term) => {
      termDisposables.push(watchServers(term, setServers));
    });

    openedRef.current = false;
    pendingOutput.current = "";

    // Which renderer paints this terminal. xterm 6 has two: its built-in DOM
    // renderer (styled spans per visible row, on the safe software path) and
    // WebGL (GPU glyph atlas, faster). The canvas renderer that used to sit
    // between them — the default here, because the DOM renderer's per-row
    // rebuild made scrolling densely colored agent output slow under WebKitGTK
    // with GPU compositing disabled (WEBKIT_DISABLE_DMABUF_RENDERER=1) — was
    // removed upstream in xterm 6. WebGL rides the GPU/driver territory the
    // DMABUF re-test failed on (docs/typing_latency_plan.md Step 4), so it
    // stays opt-in via the `terminal_webgl` experimental flag and demotes
    // itself: a construction/load failure falls back to the DOM renderer in
    // the same call, and a context lost at runtime (driver reset, or the
    // browser evicting the oldest of too many live contexts — every open pane
    // holds one) disposes the addon, which leaves the DOM renderer until the
    // pane is next on screen (WEBGL_LOSS_RETRIES). Either way the reason goes
    // to crash.log: a frozen build has no devtools, and the two renderers look
    // alike. A renderer must never take the terminal down. term.dispose() in
    // the cleanup disposes the addon if one is loaded, so no teardown is kept
    // here.
    let webglAddon: WebglAddon | null = null;
    const dropWebgl = () => {
      if (!webglAddon) return;
      const addon = webglAddon;
      webglAddon = null;
      try {
        addon.dispose();
      } catch {
        /* already torn down */
      }
    };
    // Hibernation state: true while a long-hidden pane has had its renderer
    // addon released (RENDERER_RELEASE_MS). While set, `applyRenderer` stands
    // down — a renderer-flag flip on a hidden pane would otherwise re-allocate
    // what was just released; `restoreRenderer` picks the current flag on show.
    let rendererReleased = false;
    let releaseTimer: ReturnType<typeof setTimeout> | null = null;
    let webglLosses = 0;
    // A hidden pane takes the hibernation path back: `restoreRenderer` picks
    // the current flag on show, and spends no context until then.
    const onWebglLost = () => {
      if (!webglAddon) return;
      dropWebgl();
      webglLosses += 1;
      const retry = webglLosses <= WEBGL_LOSS_RETRIES;
      reportFrontendIssue(
        "terminal-webgl",
        `context lost, ${webglLosses} in this pane${retry ? "" : "; staying on the DOM renderer"}`,
      );
      if (!retry) return;
      if (visibleRef.current) applyRenderer(webglWantedRef.current);
      else rendererReleased = true;
    };
    const applyRenderer = (wantWebgl: boolean) => {
      if (cancelled || !openedRef.current || rendererReleased || !term) return;
      if (wantWebgl) {
        if (webglAddon) return;
        try {
          webglAddon = new WebglAddon();
          webglAddon.onContextLoss(onWebglLost);
          term.loadAddon(webglAddon);
        } catch (e) {
          dropWebgl();
          reportFrontendIssue("terminal-webgl", `renderer failed to load: ${String(e)}`);
        }
      } else {
        dropWebgl();
        webglLosses = 0;
      }
    };
    applyRendererRef.current = applyRenderer;
    const releaseRenderer = () => {
      releaseTimer = null;
      if (cancelled || !openedRef.current || visibleRef.current) return;
      if (!webglAddon) return;
      dropWebgl();
      rendererReleased = true;
    };
    const restoreRenderer = () => {
      if (releaseTimer) {
        clearTimeout(releaseTimer);
        releaseTimer = null;
      }
      if (!rendererReleased) return;
      rendererReleased = false;
      applyRenderer(webglWantedRef.current);
    };
    rendererVisibilityRef.current = (nowVisible: boolean) => {
      if (nowVisible) {
        restoreRenderer();
        return;
      }
      if (releaseTimer || rendererReleased || !openedRef.current) return;
      releaseTimer = setTimeout(releaseRenderer, RENDERER_RELEASE_MS);
    };

    // THE one way buffered output reaches xterm — every catch-up goes through
    // here, never through a bare `term.write`, because output written late is
    // not the same thing as output written live. A terminal *query* in it
    // (`ESC[>c` and friends) is answered by xterm the moment it is finally
    // parsed, and that answer goes into the PTY as if typed — which is how
    // `0;276;0c` (tmux's attach probe on a remote shell tab, replayed when the
    // pane was next shown) ends up as text on the shell's command line.
    // `stripTerminalQueries` takes out the queries it knows; `staleParse`
    // counts how much stale output xterm is still parsing so `onData` can
    // refuse the replies to any it doesn't. xterm's write callback fires when
    // that exact chunk is done parsing, so the window is precise rather than a
    // timeout: a live query written afterwards is parsed after the callback, and
    // its reply still reaches the program that asked for it.
    let staleParse = 0;
    // Group B #235: an ATTACH-ONLY view opens a fresh xterm on a PTY that has
    // been running without it — a tab just popped out into its own window, or a
    // pane remounted by a reseed. Until its history has been fetched, nothing
    // may reach the terminal: live chunks are buffered like any catch-up so the
    // fetched tail can be prepended to them. The backend tags both snapshots and
    // events with byte offsets: an event may be delivered during the round trip
    // even though its bytes are already IN the snapshot, so offset filtering is
    // what makes the handoff exactly-once. Cleared by the fetch in either
    // direction — a backend too old to answer must not leave a pane mute.
    let historyPending = attachOnly || waking;
    const historyOutput: Array<{ data: string; range?: TerminalOutputRange }> = [];
    // A catch-up that lost bytes off its front: a cap cut it at a byte count
    // (here or in the backend's hidden-spell buffer, whose replay then starts
    // past the last offset this pane saw). Claude Code redraws only the cells
    // that changed, from where it believes the cursor and the screen are, so
    // a fragment of that stream written over the screen this pane last showed
    // leaves both frames interleaved — a dialog drawn through an old diff —
    // and the Reader reads that mess as the question. Only a full repaint
    // recovers, which a size change makes every TUI do.
    let catchUpLost = false;
    /** End offset of the last output this pane took, live or replayed. */
    let seenEnd: number | undefined;
    let repaintTimer: ReturnType<typeof setTimeout> | null = null;
    const restoreWidth = () => {
      if (repaintTimer) clearTimeout(repaintTimer);
      repaintTimer = null;
      if (!term) return;
      notePtyResize(id);
      invoke("pty_resize", { id, cols: term.cols, rows: term.rows }).catch(() => {});
    };
    const nudgeRepaint = () => {
      if (!term || term.cols < 3 || repaintTimer) return;
      notePtyResize(id);
      invoke("pty_resize", { id, cols: term.cols - 1, rows: term.rows }).catch(() => {});
      repaintTimer = setTimeout(restoreWidth, LOST_CATCH_UP_REPAINT_MS);
    };
    const keepPending = (data: string) => {
      pendingOutput.current += data;
      // Trim with hysteresis: cutting exactly to the cap on every chunk past
      // it re-copies the whole buffer per chunk (a ~1 MB memcpy up to ~60×/s
      // per chatty hidden tab, forever). Letting it grow to 2× and cutting
      // back to the cap costs one copy per megabyte of new output instead.
      if (pendingOutput.current.length > PENDING_OUTPUT_CAP * 2) {
        pendingOutput.current = pendingOutput.current.slice(-PENDING_OUTPUT_CAP);
        catchUpLost = true;
      }
    };
    const flushPending = () => {
      if (historyPending || !term) return;
      const buffered = pendingOutput.current;
      if (!buffered) return;
      pendingOutput.current = "";
      const catchUp = stripTerminalQueries(buffered);
      if (!catchUp) return;
      staleParse += 1;
      term.write(catchUp, () => {
        staleParse = Math.max(0, staleParse - 1);
      });
      if (catchUpLost) {
        catchUpLost = false;
        nudgeRepaint();
      }
    };

    // Write PTY output to the terminal only while the pane is open AND visible;
    // buffer it otherwise — a hidden pane's xterm still parses and schedules
    // renders for every chunk, which is what background agent tabs must not
    // cost (see PENDING_OUTPUT_CAP). Draining the buffer before a direct write
    // keeps ordering safe even if a chunk lands between the visibility flip
    // and the flush-on-show in doFit.
    const writeTerm = (data: string) => {
      if (term && openedRef.current && visibleRef.current && !historyPending) {
        flushPending();
        term.write(data);
      } else {
        keepPending(data);
      }
    };

    // True only when the container is actually laid out (visible, non-zero size).
    const hasLayout = () => {
      const el = containerRef.current;
      return (
        !!el && el.offsetParent !== null && el.clientWidth > 0 && el.clientHeight > 0
      );
    };

    // Open the terminal into its container the first time the pane is visible and
    // sized, then flush any output buffered while it was hidden.
    const tryOpen = () => {
      if (openedRef.current || cancelled) return;
      if (!visibleRef.current || !hasLayout() || !containerRef.current) return;
      // Sweep the container before opening. Any xterm element still in it is
      // a LEAKED one from an earlier lifecycle whose `dispose()` did not get
      // as far as removing it
      // (see the teardown below). xterm's `open()` unconditionally creates a
      // fresh element and appends it, so without this the leftover survives as a
      // sibling — and since the container is a flex COLUMN, the two split the
      // pane into a live terminal and a frozen one stacked above/below it, each
      // with its own scrollbar and each painting whatever theme it was last
      // given. That is the "one Claude tab, two scrollable halves, one light one
      // dark" report. Clearing here makes the duplicate impossible whatever the
      // dispose failed on. Only xterm elements: a card already portaled in
      // is React's (`sweepXtermElements`).
      sweepXtermElements(containerRef.current);
      const built = buildTerm();
      built.open(containerRef.current);
      openedRef.current = true;
      // Renderer addons need the opened element — see the manager above.
      applyRenderer(webglWantedRef.current);
      // Adopt the current scheme now that there is a renderer to take it. The
      // terminal was constructed with whatever `colorScheme` was at build — which
      // is `undefined` on a cold start, since settings load asynchronously — and
      // the theme effect deliberately skips a closed terminal, so without this a
      // pane opened after the settings landed would keep the fallback theme.
      built.options.theme = terminalTheme(colorSchemeRef.current);
      fitRef.current?.fit();
      flushPending();
      noteFit(built.cols, built.rows);
      notePtyResize(id);
      invoke("pty_resize", { id, cols: built.cols, rows: built.rows }).catch(() => {});
      // Over a shown Reader its composer takes the keyboard, not the hidden xterm.
      if (focusedRef.current && !readerOnRef.current) built.focus();
      // The pane may keep growing right after open — the startup fullscreen
      // transition (especially on a larger screen) and late web-font load both
      // change the final cell geometry after this first fit. Re-fit on the next
      // frame, shortly after, and once fonts settle so cols/rows match the final
      // pane size instead of the size at open time.
      requestAnimationFrame(() => { if (!cancelled) doFitRef.current?.(); });
      setTimeout(() => { if (!cancelled) doFitRef.current?.(); }, 300);
      document.fonts?.ready?.then(() => { if (!cancelled) doFitRef.current?.(); }).catch(() => {});
    };

    // What this tab counts as for the usage recap. A `local_agent` tab always
    // carries its model in the env Tabtivity spawned it with, and that is the only
    // signal here that distinguishes it from the cloud agent of the same command
    // (a local model driven through `vibe` still has cmd "vibe") — TerminalView
    // is handed cmd/env, not the TabEntry's kind.
    const kind: TabKind = terminalViewKind({ kind: declaredKind, cmd, env });
    const agentLeaf = agentPromptLeaf({ kind, cmd, env });
    // A shell tab can be RESUMED with no initialInput to type — a tmux reattach on
    // reconnect/relaunch. tmux probes the outer terminal on attach (secondary DA,
    // `ESC[>c`); xterm's reply arrives after tmux has handed the pane to the shell,
    // so it lands in readline as `^[[>0;276;0c`. Open the same startup-suppression
    // window (line 226 only opens it for an auto-run tab) for ANY shell tab, closed
    // on the first real keystroke in onData below — so the reattach junk is eaten
    // but a program the user later launches still gets its own identity replies.
    if (kind === "shell") initialInputPending.current = true;
    const scope = splitPtyId(id)?.scope ?? ROOT_SCOPE;

    /** One thing asked: a prompt to an agent, or a command in a shell. */
    const countSubmit = () => {
      if (agentLeaf) {
        bumpUsage(scope, sub(METRIC.AGENT_PROMPT, agentLeaf));
        // "Agent tabs you used today" — once per tab per day, however much you
        // then ask it.
        markAgentActive(scope, id, sub(METRIC.AGENT_ACTIVE, agentLeaf));
        noteAgentSubmit(id);
      } else if (kind === "shell") {
        bumpUsage(scope, METRIC.SHELL_COMMAND);
      }
    };

    // Scheduler input is registered by the PTY-owning main-window view, and by
    // a popout's view in the popout's own heap — that heap's registry serves
    // only its Chat composer (the schedule hosts run in the main window), so
    // it never becomes a second delivery owner. An attach-only mirror in the
    // main window (root console, overlay column) registers nothing. Readiness
    // waits for terminal-ready plus real TUI output and a short settle
    // cushion, matching the initial-input gate below. A woken sleeping pane
    // keeps the settledness its parked stand-in carried.
    const takesPrompts = !attachOnly || isDetachedWindow();
    let settledOnce = waking && !!parked?.settled;
    // A hook turn begun before this lifecycle is an earlier CLI's (a relaunch
    // keeps the PTY id and the activity store's turn).
    const lifecycleAt = Date.now();
    const settle = () => {
      if (settledOnce) return;
      settledOnce = true;
      wakePhoneHolds();
    };
    const armScheduledReady = () => {
      if (!inputTargetId || !takesPrompts || !terminalReadySeen.current || firstOutputAt.current === null) return;
      if (scheduledSettleTimer.current) clearTimeout(scheduledSettleTimer.current);
      scheduledReady.current = false;
      // Every new output chunk restarts the cushion. This closes the short gap
      // before the activity store's sustained-output debounce calls an agent
      // "working": scheduling must still wait until the TUI itself is quiet.
      scheduledSettleTimer.current = setTimeout(() => {
        if (cancelled) return;
        scheduledReady.current = true;
        settle();
      }, SCHEDULED_SETTLE_MS);
    };
    /**
     * Whether a scheduled prompt may be typed into this tab right now.
     *
     * The local arming above is driven by `terminal-output`, which a HIDDEN pane
     * never receives at all: the backend streams output only to visible views
     * and condenses the rest into throttled `terminal-activity-batch` digests.
     * So a tab that has not been looked at since it was mounted — every agent
     * tab but the active one after a relaunch — armed nothing, and the scheduler's
     * `ready()` gate stayed false forever: a prompt aimed at it from the Agents
     * view sat queued until it read "missed", while the agent sat idle. Delivery
     * is deliberately not gated on the tab being focused, so readiness must not
     * be either.
     *
     * The fallback reads the same output stamp the digests keep up to date
     * (`stores/activity`, fed app-wide by `AppShell`), and applies the identical
     * settle cushion: terminal-ready, output seen, and quiet since. Panes that do
     * get their own stream keep using the local arming, which is finer-grained
     * than the throttled digest.
     */
    const scheduledInputReady = () => {
      if (scheduledReady.current) return true;
      if (!terminalReadySeen.current) return false;
      const last = lastPtyOutputAt(id);
      const quiet = last !== undefined && Date.now() - last >= SCHEDULED_SETTLE_MS;
      // Every quiet reading counts toward `started`, not only one taken by
      // `started` itself: a hidden pane never runs the arming timer, and the
      // idle gate asks this, so its first delivery used to leave the pane
      // "not started" for the whole turn it began.
      if (quiet) settle();
      return quiet;
    };
    /**
     * Whether a phone prompt may be typed while the agent works
     * (`queueableWhileBusy`), so the CLI's own queue decides when the agent
     * takes it: the CLI has drawn and gone quiet once, or its hooks report a
     * turn begun in this lifecycle — a CLI mid-turn is up, though a hidden
     * pane may never have seen it quiet. Not the bare terminal-ready event — a
     * brand-new tab is ready before its CLI has started, and what is typed
     * into a CLI still starting is lost (the phone markup's new-tab Submit
     * held its prompt into exactly that window). Once settled it stays so: a
     * working agent redraws without pause.
     */
    const scheduledInputStarted = () => {
      if (!settledOnce && ((agentDeliveryTurn(id)?.startedAt ?? 0) >= lifecycleAt || scheduledInputReady())) settle();
      return settledOnce;
    };
    // A Windows host's ssh or container tab still ends in a POSIX shell.
    // A shell tab's default location is "remote", i.e. `remoteHostId`
    // "primary" even in the root console or a local project, where the
    // backend resolves it to the local shell: only a worker host or a
    // project that really is remote makes this a POSIX shell.
    const onRemoteHost = () => !localOnly && ((!!remoteHostId && remoteHostId !== "primary") ||
      !!useProjectsStore.getState().projects.find((p) => p.id === projectId)?.remote);
    const unregisterScheduled = inputTargetId && takesPrompts
      ? registerScheduledAgentInput(inputTargetId, {
          ptyId: id,
          ready: scheduledInputReady,
          started: scheduledInputStarted,
          // A pane never shown has no terminal — and parsed no output, so no
          // mode either: the answer for it is what it always was.
          bracketedPaste: () => term?.modes.bracketedPasteMode === true,
          // The family decides whether the markers are used at all: a prompt
          // pasted into Claude Code arrives as `<pasted_content>` rather than
          // as the question (`bracketsAgentMessage`).
          agent: cmd,
          recordAuthorizedInput: () => {
            noteUserInput(id);
            countSubmit();
          },
          // A prefix command (`/clear`, `/model …`) stamps input so its output
          // reads as this tab working, but is deliberately NOT counted: the
          // usage recap counts prompts asked, and a slash command is not one.
          noteInput: () => noteUserInput(id),
          // OpenCode's dialogs (a picker the Reader's model chip left up, say)
          // take typed words instead of the agent; read off the viewport.
          dialogCloseKeys: () => (term && isOpenCodeTab(cmd) ? openCodeDialogCloseKeys(bufferRows(term.buffer.active, term.rows)) : []),
          // Read before a prompt goes in (a dialog would take its words) and
          // after (whether it went, `submitLanding`); only while shown, since a
          // hidden pane's xterm is not fed.
          liveScreen: () => (term && openedRef.current && visibleRef.current
            ? { buffer: term.buffer.active, rows: term.rows, cols: term.cols, agentLabel: agentLabelOfCmd(cmd) }
            : null),
          // A local Windows pane's ConPTY feeds a paste to the CLI a key
          // event at a time; Codex's submit keys wait until it shows, or it
          // pastes them into the words and sends nothing. Codex only: its
          // box is the one whose drawing `typedLanded` reads. The screen is
          // readable only while this pane parses its output.
          ...(IS_HOST_WINDOWS && !sandbox && isCodexCommand(cmd) && !onRemoteHost()
            ? {
                watchTyped: (message: string) =>
                  watchTypedLanding(
                    () => (term && openedRef.current && visibleRef.current ? bufferTail(term.buffer.active, term.rows) : null),
                    message,
                  ),
              }
            : {}),
        })
      : undefined;

    /** A keystroke (or paste) of the user's, on its way to the PTY. */
    const forwardInput = (data: string) => {
      // A bare Escape / Ctrl+C is the user cutting the agent off: its hook
      // verdict of "working" would otherwise stand (an interrupted turn fires
      // no Stop) — see noteUserInput.
      //
      // Only a person's keystrokes are stamped. xterm also answers the TUI's
      // queries and sends focus / mouse reports through this same callback
      // (`isTerminalAutoReply`); they reach the PTY like anything else, but
      // stamped as input they read as a prompt the user just submitted, and
      // a scheduled prompt aimed at a tab that was merely clicked into then
      // waited for a Stop that no submission was going to bring.
      if (!isTerminalAutoReply(data)) {
        // Read before the keystroke retires the agent's decision verdict.
        const deciding = useActivityStore.getState().attentionByTab[id] === "decision";
        // The user types into this pane, so its screen is live: a key that
        // leaves a dialog up (the next of several questions) keeps the mark.
        const agentPane = kind === "agent" || kind === "local_agent";
        noteUserInput(id, isInterruptInput(data), agentPane ? {
          navigate: isDialogNavigationInput(data),
          stillAsking: () => dialogOnScreen(id, agentLabelOfCmd(cmd)),
        } : undefined);
        noteInputFrom(id, "desktop");
        if (noteInput(id, data) > 0) countSubmit();
        // What sits unsent in the input box holds Tabtivity's own deliveries
        // back (`AgentScheduleHost`), whose line reset would wipe it.
        if (agentPane && !deciding) noteDraftInput(id, data);
        // A typed `/clear` (or `/new`) offers "Undo clear" and empties the
        // Reader — the one way the window learns of it at once (Codex's hook
        // waits for the next prompt). One picked in the CLI's slash popup is
        // read off the screen, which the Enter has not reached yet.
        if ((kind === "agent" || kind === "local_agent") && noteTypedLine(id, data, () => (term ? screenAtCursor(term.buffer.active) : null))) {
          noteTypedClear(id);
        }
        // The prompt strip's own reading of what was asked, CLI-blind: a
        // one-key answer or a session command is not a prompt.
        if (kind === "agent" || kind === "local_agent") {
          notePromptTrailInput(id, data, deciding, (text) => text.length > 1 && !isSessionCommand(text));
        }
      }
      writePtyInput(id, PTY_ENCODER.encode(data)).catch(console.error);
    };

    // An agent tab's auto-typed line (Claude's `/rename <project>`, which also
    // names the Remote Control session) is typed a second or more after launch,
    // once the TUI has booted. Anything the user typed in that window landed in
    // the same input box and the two ran together — `/rename Projhello`. So the
    // user's keystrokes are held until that line has been submitted and then
    // replayed in order; the program's own terminal replies (DA, cursor
    // position, focus) still pass straight through, since its boot waits on them.
    // A launch that types nothing after all (trust dialog, already claimed)
    // DROPS what was held: flushed into Claude's trust dialog, an Enter would
    // answer `No, exit`. `HOLD_INPUT_MAX_MS` bounds the hold for a spawn that
    // never reports ready, so the pane can never lock the keyboard for good.
    //
    // A Claude whose version takes `--name` never gets the line typed at all:
    // `pty_spawn` puts the name on the launch argv and answers `named`, and the
    // hold lifts the moment it does. Only a Claude Tabtivity cannot vouch for (a
    // container's or a remote host's, an old or not-yet-probed host CLI) is
    // still typed at. `launchNamed` is null until the spawn has answered.
    const launchName = attachOnly || waking ? null : claudeLaunchName(cmd, initialInput);
    let launchNamed: boolean | null = launchName ? null : false;
    // A browser page that opened a tab another page already runs is attached
    // to the running program (`pty_spawn` answers `attached`, TODO #2347):
    // nothing is typed into it on the launch's behalf.
    let launchAttached = false;
    let holdingInput = !attachOnly && !waking && !!initialInput && (kind === "agent" || kind === "local_agent");
    const heldInput: string[] = [];
    let holdInputTimer: ReturnType<typeof setTimeout> | null = null;
    const releaseHeldInput = (flush: boolean) => {
      if (!holdingInput) return;
      holdingInput = false;
      if (holdInputTimer) clearTimeout(holdInputTimer);
      const held = heldInput.splice(0);
      if (flush && !cancelled) for (const data of held) forwardInput(data);
    };
    if (holdingInput) holdInputTimer = setTimeout(() => releaseHeldInput(false), HOLD_INPUT_MAX_MS);

    // Wire keyboard input → PTY write. The input stamp is what licenses this
    // tab's later output to show as "working"/"done" (see noteUserInput).
    //
    // This is also the one place Tabtivity sees everything the user asks an agent,
    // so the usage recap's "you asked them N things" is counted here (see
    // lib/agents/promptCount): Enter with content pending = one submit.
    onBuild.push((term) => term.onData((data) => {
      if (staleParse > 0 && isTerminalReport(data)) {
        return; // an answer to a query xterm only just parsed out of replayed output
      }
      if (initialInputPending.current && isTerminalIdentityResponse(data)) {
        return; // swallow the startup / tmux-reattach identity reply (see above)
      }
      // A genuine user keystroke — a printable char or Enter, i.e. NOT an
      // ESC-prefixed control — closes the identity-suppression window. Terminal
      // auto-reports (cursor-position `\x1b[…R`, other DA replies) are ALSO delivered
      // through onData and are ESC-prefixed; they must NOT lift the gate, or a late
      // DA2 reply arriving on the tmux-attach probe burst right after one of them
      // would leak to the shell prompt as `^[[>0;276;0c` (the resume bug). A program
      // that needs DA detection is launched by keystrokes, which close the window
      // first, so its own replies still flow through.
      if (initialInputPending.current && data && !data.startsWith("\x1b")) {
        initialInputPending.current = false;
      }
      if (holdingInput && !isTerminalAutoReply(data)) {
        heldInput.push(data); // replayed once the auto-typed line is in (above)
        return;
      }
      forwardInput(data);
    }));

    // A terminal bell means the agent wants to be looked at NOW, so it shortcuts
    // the quiet window the activity store otherwise waits out before calling a
    // turn finished. It is only a hint, never the source of truth: agents ring it
    // optionally, and a pane that has never been opened has no xterm to parse it
    // at all. WHAT the agent wants (a decision vs a finished turn) is worked out
    // in the store from the raw output tail — reading the screen here would race
    // the paint, since onBell fires as xterm parses the BEL, before the prompt
    // that follows it in the same chunk has landed in the buffer.
    // xterm fires this only for a real BEL control, not an OSC title terminator,
    // so title changes don't false-trigger. Disposed with `term` on unmount.
    onBuild.push((term) => term.onBell(() => {
      useActivityStore.getState().noteBell(id);
    }));

    // OSC 52 clipboard write: TUIs (Claude Code's own copy action among them)
    // set the system clipboard by writing `ESC ] 52 ; c ; <base64> BEL/ST`
    // rather than relying on a host-side mouse selection — the standard escape
    // for "copy this over SSH/tmux where the program can't reach the clipboard
    // itself". xterm parses OSC codes but performs no action on 52 without a
    // handler, so the CLI reports success (it only confirms the write *reached
    // the terminal*) while the OS clipboard silently keeps its old contents.
    // `c` is the only target register Tabtivity has one clipboard for; a `?`
    // query (read-back) is intentionally left unhandled — implementing it would
    // let any program read whatever the user last copied elsewhere.
    // Gated rather than trusted: the payload is sanitized and capped by
    // `decodeOsc52Clipboard` (newlines stripped, read-back refused), and the write
    // is allowed only while THIS pane has the keyboard focus — so a background
    // agent, a build script or a remote host cannot silently swap the clipboard
    // out from under whatever the user is actually working in. Every accepted
    // write announces itself in the transient toast, so a clipboard the user did
    // not fill is never a surprise.
    // Live output only: a catch-up (`staleParse`) was written while nobody
    // looked — or, for a pane woken from sleep or a popout, is the tail of
    // output an earlier xterm already parsed — so a copy in it is either a
    // background program's or one the clipboard took long ago; replayed, it
    // would put back whatever the agent copied an hour before.
    onBuild.push((term) => termDisposables.push(term.parser.registerOscHandler(52, (data) => {
      if (!focusedRef.current || staleParse > 0) return true;
      const text = decodeOsc52Clipboard(data);
      if (text === null) return true;
      // Through the backend, not `navigator.clipboard`: this write comes with PTY
      // output, not from a click or key, so the webview refuses it (see
      // `copy_text_to_clipboard`). Announced only once the backend took it.
      invoke("copy_text_to_clipboard", { text })
        .then(() => useProjectsStore.setState({ switchToast: clipboardNoticeRef.current }))
        .catch(() => {});
      return true;
    })));

    // Copy-on-select: a mouse-made selection (drag, double/triple-click) copies
    // itself to the clipboard with no chord needed, matching most native
    // terminals. xterm fires `onSelectionChange` once, from inside its own
    // mouseup handler, so the copy is made right there. Right-click on a
    // selection, Ctrl+Shift+C and keyboard select copy explicitly.
    //
    // The copied text rejoins the rows tmux and the agent CLIs wrapped
    // (`copyableSelection`); an Alt-drag column selection is copied as drawn.
    // Every copy the user makes goes through here so each one is announced in
    // the same transient toast the OSC 52 path uses, once the clipboard took it
    // — and a refused one says so.
    //
    // Through the backend first, like OSC 52 (`copyText`): the webview's
    // `navigator.clipboard` writes only while WebKit still counts the press as
    // a user gesture, and it drops some mouse-up copies outright. The webview
    // stays as the fallback (and for text past the backend's cap).
    const copyToClipboard = (text: string) => {
      writeClipboard(text)
        .then(() => useProjectsStore.setState({ switchToast: copiedNoticeRef.current(text) }))
        .catch(() => useProjectsStore.setState({ switchToast: copyFailedRef.current }));
    };
    let columnSelect = false;
    // Keyboard select (see lib/terminal/keyboardSelect): the cursor and anchor
    // while the mode is on, drawn with xterm's own selection. Its steps are not
    // copies, so copy-on-select stands aside until Enter copies the result.
    let keySelect: KeySelectState | null = null;
    // Mouse-mode escapes from the program would otherwise wipe a selection —
    // mid-drag included — whenever they arrive (see `installMouseModeGuard`).
    let mouseModeGuard: ReturnType<typeof installMouseModeGuard> | null = null;
    onBuild.push((term) => {
      term.onSelectionChange(() => {
        if (keySelect) return;
        const sel = copyableSelection(term, columnSelect);
        if (sel) copyToClipboard(sel);
      });
      mouseModeGuard = installMouseModeGuard(term);
      termDisposables.push(mouseModeGuard);
    });

    // Keyboard select only ever runs on a built terminal (its keys come through
    // xterm); the guards below are for the type, not for a path that happens.
    const drawKeySelect = () => {
      if (!keySelect || !term) return;
      const { column, row, length } = keySelectHighlight(keySelect, term.cols);
      term.select(column, row, length);
      const top = scrollToShow(keySelect.cursor.y, term.buffer.active.viewportY, term.rows);
      if (top !== null) term.scrollToLine(top);
    };
    const enterKeySelect = () => {
      if (!term) return;
      const buf = term.buffer.active;
      keySelect = startKeySelect({ x: buf.cursorX, y: buf.baseY + buf.cursorY }, term.getSelectionPosition(), term.cols);
      setKeySelecting(true);
      drawKeySelect();
    };
    const leaveKeySelect = () => {
      if (!keySelect) return;
      keySelect = null;
      setKeySelecting(false);
      term?.clearSelection();
    };
    // Copy what keyboard select holds (the cursor's row when nothing is
    // anchored) and leave the mode.
    const copyKeySelect = () => {
      if (!keySelect || !term) return;
      const buf = term.buffer.active;
      const text = joinedSelectionText((y) => buf.getLine(y), term.cols, keySelectRange(keySelect, term.cols));
      leaveKeySelect();
      if (text.trim()) copyToClipboard(text);
    };
    const onKeySelectKey = (e: KeyboardEvent) => {
      if (!keySelect || !term || e.key === "Shift" || e.key === "Control" || e.key === "Alt" || e.key === "Meta") return;
      const buf = term.buffer.active;
      const step = keySelectStep(keySelect, e, {
        cols: term.cols,
        rows: term.rows,
        length: buf.length,
        lineText: (y) => buf.getLine(y)?.translateToString(true) ?? "",
      }, IS_MAC);
      if (step.kind === "move") {
        keySelect = step.state;
        drawKeySelect();
      } else if (step.kind === "copy") copyKeySelect();
      else if (step.kind === "exit") leaveKeySelect();
    };

    // Paste the OS clipboard into the running program. `term.paste` rather than a
    // raw `writePtyInput`: it normalizes newlines to CR and — when the program
    // asked for bracketed paste, as every agent TUI does — wraps the text in the
    // `ESC[200~ … ESC[201~` markers that tell it "this is pasted, not typed". A
    // multi-line paste then lands in the composer as one block instead of a burst
    // of Enters that submits the first line and types the rest into what it
    // opened. The text leaves through xterm's own `onData` handler above, so it
    // counts as user input exactly like a keystroke does. A clipboard with no
    // text may hold an image (a screenshot): that is typed the way a dropped
    // file is (`pasteClipboardImage`).
    const pasteClipboard = () => {
      readClipboardText()
        .catch(() => "")
        .then((text) => {
          if (text) {
            term?.paste(text);
            return;
          }
          void pasteClipboardImage(id, zoomable).then(({ text: typed, error }) => {
            if (typed) term?.paste(typed);
            if (error) useProjectsStore.setState({ switchToast: tRef.current(error) });
          });
        });
    };

    // Agent CLIs set the terminal title (OSC 0/2) to a short summary of what
    // they're doing — the same signal a native terminal shows in its tab. Capture
    // it per tab so the tab hover card can surface it as the agent task summary.
    // Disposed with `term` on unmount.
    onBuild.push((term) => term.onTitleChange((title) => {
      useAgentTaskStore.getState().setTabTitle(id, title);
    }));

    // Copy/paste: xterm binds neither itself, so without this the terminal has no
    // way to copy a selection (the agent-terminal "can't copy" report). Use the
    // standard terminal chords — Ctrl+Shift+C copies the current selection, Ctrl+
    // Shift+V pastes clipboard text into the PTY — and deliberately leave plain
    // Ctrl+C alone so it still sends SIGINT to the running program (interrupting
    // an agent). Returning false swallows the chord so xterm doesn't also forward
    // it to the PTY as a control sequence.
    // Apply a new font size to this pane and (when `persist`) save + broadcast it
    // so every other open agent pane restyles to match. Refit on the next frame:
    // xterm needs a beat to re-measure the cell after fontSize changes before
    // FitAddon can read the new geometry.
    const applyFontSize = (size: number, persist: boolean) => {
      const next = clampFontSize(size);
      // A pane not built yet reads the persisted size when it is (see
      // `buildTerm`), so there is nothing to apply here.
      if (term && next !== term.options.fontSize) {
        term.options.fontSize = next;
        requestAnimationFrame(() => { if (!cancelled) doFitRef.current?.(); });
      }
      if (persist) {
        try {
          localStorage.setItem(AGENT_FONT_KEY, String(next));
        } catch {
          /* ignore storage failures */
        }
        window.dispatchEvent(new CustomEvent<number>(AGENT_ZOOM_EVENT, { detail: next }));
      }
    };

    // Codex is the one agent whose Shift+Tab has to be re-encoded on its way to
    // the PTY; resolved once here from the pane's command.
    const csiUShiftTab = isCodexCommand(cmd);

    onBuild.push((term) => term.attachCustomKeyEventHandler((e) => {
      if (e.type !== "keydown") return true;
      // Keyboard select owns every key while it is on: nothing reaches the
      // program (so an arrow never moves the agent's own cursor) and nothing
      // bubbles to the window's chords (Esc leaves the mode, not fullscreen).
      if (keySelect) {
        e.preventDefault();
        e.stopPropagation();
        onKeySelectKey(e);
        return false;
      }
      // Ctrl +/-/0 zoom (agent panes only). preventDefault stops WebKit's own
      // page-zoom; returning false stops xterm forwarding the chord to the PTY;
      // stopPropagation stops the WINDOW-level per-window zoom handler (useKeyboard
      // / DetachedApp) from ALSO webview-zooming — an agent pane zooms its FONT, not
      // the whole window.
      const overrides = useSettingsStore.getState().settings?.keyboard_shortcuts as ShortcutMap | undefined;
      const zoom = zoomable ? zoomFor(e, overrides) : null;
      if (zoom) {
        const cur = term.options.fontSize ?? DEFAULT_FONT_SIZE;
        e.preventDefault();
        e.stopPropagation();
        applyFontSize(zoom === "in" ? cur + 1 : zoom === "out" ? cur - 1 : DEFAULT_FONT_SIZE, true);
        return false;
      }
      // Ctrl+Shift+←/→ (as bound): the pane's previous / next tab. Left unhandled
      // so xterm neither sends it to the PTY nor cancels it, and the window's
      // keyboard handler steps the tab (lib/shortcuts/terminalTabChord). Plain
      // Shift+←/→ is deliberately left alone — an agent CLI (Codex) uses it.
      // F11 (the window's fullscreen toggle, as bound) is handed over the same way.
      if (terminalYieldsChord(e, overrides)) return false;
      // Shift+Tab in a Codex pane. xterm.js would send the legacy backtab, which
      // Codex's permission-mode cycle does not recognize — send the CSI-u form of
      // Tab+Shift it does read instead (see terminalControl.shiftTabForAgent).
      // Every other agent cycles on the backtab, so nothing else is re-encoded.
      if (csiUShiftTab && e.code === "Tab" && e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
        e.preventDefault();
        noteUserInput(id);
        writePtyInput(id, PTY_ENCODER.encode(CSI_U_SHIFT_TAB)).catch(console.error);
        return false;
      }
      // Copy / paste / keyboard select — Ctrl+Shift+C / V / X unless rebound
      // (`terminalChordFor`). preventDefault on each: returning false only
      // stops xterm, not the webview. WebKitGTK binds Ctrl+Shift+V to its own
      // paste command, whose native `paste` event lands on xterm's textarea
      // and pastes a second copy next to pasteClipboard's (the "pastes twice"
      // report).
      const termChord = terminalChordFor(e, overrides);
      if (termChord) {
        e.preventDefault();
        if (termChord === "terminalCopy") {
          const sel = copyableSelection(term, columnSelect);
          if (sel) copyToClipboard(sel);
        } else if (termChord === "terminalPaste") {
          pasteClipboard();
        } else {
          enterKeySelect();
        }
        return false;
      }
      // Plain Ctrl+V in an agent pane pastes too, as in a chat box. The agent
      // CLIs read it as "paste the clipboard's image", which a fenced one
      // cannot do itself (its private /tmp and /run hide the display), so the
      // image comes through `pasteClipboard` instead.
      if (zoomable && e.key.toLowerCase() === "v" && e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey) {
        e.preventDefault();
        pasteClipboard();
        return false;
      }
      // Alt+arrow keeps the word-jump encoding xterm 5 gave it (xterm 6 sends
      // the plain Alt form — see altArrowWordJump). Sent through `term.input`
      // so it leaves by the same `onData` path a keystroke does, and cancelled
      // the way xterm cancels a key it has sent.
      const wordJump = altArrowWordJump(e);
      if (wordJump) {
        e.preventDefault();
        e.stopPropagation();
        term.input(wordJump, true);
        return false;
      }
      return true;
    }));

    // Subscribed by id through the shared bus (lib/terminal/terminalBus) rather than each
    // pane calling `listen()` itself — the backend emits these window-wide, not
    // scoped per PTY, so one `listen()` per mounted terminal meant every output
    // chunk from every running PTY was dispatched to and filtered by every
    // mounted terminal (CenterPanel keeps every loaded active scope mounted).
    // The bus does that dispatch once, in O(1) per id, no matter how many panes
    // are mounted. Subscribing is synchronous, so these are wired up before
    // `setupAndSpawn` below ever awaits `pty_spawn` — no output can arrive first.
    unlistenOutput.current = onTerminalOutput(id, (data, range) => {
      // Record when the spawned program first produces output — used to tell
      // when an agent TUI has actually started so we don't type the
      // initialInput before it can accept keystrokes (see below).
      if (firstOutputAt.current === null) firstOutputAt.current = Date.now();
      armScheduledReady();
      if (range) seenEnd = range.endOffset;
      if (historyPending) historyOutput.push({ data, range });
      else writeTerm(data);
    });

    // The backend's replay of what streamed while this pane was hidden
    // (visible-only streaming — a hidden pane's PTY emits no terminal-output
    // at all; showing it drains the Rust-side buffer as one of these). It is
    // STALE output written late, so it goes through pendingOutput and
    // flushPending's stripTerminalQueries guard, never a bare term.write — a
    // terminal query in it would be answered on parse and typed into the
    // shell (the tmux attach-probe bug flushPending documents).
    unlistenReplay.current = onTerminalReplay(id, (data, range) => {
      if (firstOutputAt.current === null) firstOutputAt.current = Date.now();
      armScheduledReady();
      if (historyPending) {
        if (range) seenEnd = range.endOffset;
        historyOutput.push({ data, range });
        return;
      }
      // The backend's cap cut the hidden spell's front off: the replay starts
      // past what this pane last took (`catchUpLost`).
      if (range && seenEnd !== undefined && range.startOffset > seenEnd) catchUpLost = true;
      if (range) seenEnd = range.endOffset;
      keepPending(data);
      if (openedRef.current && visibleRef.current) flushPending();
    });

    unlistenReady.current = onTerminalReady(id, () => {
      terminalReadySeen.current = true;
      armScheduledReady();
      writeTerm("\r\n");
      if (initialInput && !initialInputSent.current) {
        if (!claimInitialInput(id, initialInput)) {
          initialInputSent.current = true;
          initialInputPending.current = false;
          releaseHeldInput(false);
          return;
        }
        initialInputSent.current = true;
        // `terminal-ready` fires as soon as the PTY is spawned, but an agent
        // TUI (Claude, etc.) needs a beat to boot before it reads stdin.
        // Typing the command immediately means the keystrokes/Enter land
        // before the input box is live, so the text appears but never
        // submits. Wait until the program has produced output for a short
        // cushion (boot done) — capped by a hard timeout — then type the
        // text and submit it with a single Enter (CR) a beat later, as a
        // separate write so a trailing newline isn't swallowed by the TUI's
        // bracketed-paste/buffered input handling.
        const READY_CUSHION_MS = 1200;
        const MAX_WAIT_MS = 5000;
        // Longer than the resize debounce (`PTY_RESIZE_DEBOUNCE_MS`), so a refit
        // still on its way to the PTY holds the typing back.
        const SIZE_SETTLE_MS = 400;
        const scheduledAt = Date.now();
        const typeWhenReady = () => {
          if (cancelled) return;
          const elapsed = Date.now() - scheduledAt;
          const firstOut = firstOutputAt.current;
          const ready =
            launchNamed !== null &&
            firstOut !== null &&
            Date.now() - firstOut >= READY_CUSHION_MS &&
            Date.now() - ptySizeAt.current.at >= SIZE_SETTLE_MS;
          if (!ready && elapsed < MAX_WAIT_MS) {
            initialEnterTimer.current = setTimeout(typeWhenReady, 100);
            return;
          }
          if (launchNamed || launchAttached) {
            initialInputPending.current = false;
            return; // named at launch, or joined a running one — nothing to type
          }
          // Last look before typing, for every agent: a CLI asking whether to
          // trust the folder must be answered by the user, never by our Enter
          // (Claude's default is `No, exit`; Codex's and Gemini's default is to
          // trust). For Claude it also backs up the backend probe below, which
          // can be wrong (a stale backend, a trust store the spawn does not read).
          const active = termRef.current?.buffer?.active;
          if (
            kind === "agent" &&
            active &&
            showsAgentTrustDialog(bufferTail(active))
          ) {
            initialInputPending.current = false;
            releaseHeldInput(false);
            return;
          }
          // Typed on the user's behalf — they triggered the flow that
          // opened this tab with a command, so its work counts as asked-for.
          noteUserInput(id);
          writePtyInput(
            id,
            PTY_ENCODER.encode(initialInputForPty(initialInput, kind, IS_HOST_WINDOWS && !sandbox && !onRemoteHost())),
          ).catch(console.error);
          initialEnterTimer.current = setTimeout(() => {
            initialInputPending.current = false;
            const enteredAt = Date.now();
            writePtyInput(id, new Uint8Array([0x0d])).catch(console.error);
            // A Claude or OpenCode still starting can drop this Enter (`freshSubmit.ts`).
            // A slash command (`/rename`) begins no turn for a hook to confirm.
            if (kind === "agent" && dropsFreshEnter(cmd) && !initialInput.trimStart().startsWith("/")) {
              void confirmFreshSubmit(
                id,
                enteredAt,
                () => writePtyInput(id, new Uint8Array([0x0d])).then(() => true),
                () => !cancelled,
              );
            }
            // What the user typed meanwhile goes into the prompt the submitted
            // line leaves behind, not onto its end.
            initialEnterTimer.current = setTimeout(() => releaseHeldInput(true), HELD_INPUT_FLUSH_MS);
          }, 200);
        };

        // …but only into a launch that is ready to be typed at. Claude opens
        // its "Is this a project you created or one you trust?" dialog in a
        // folder it has not been trusted in, and that dialog's highlighted row
        // is `No, exit` — so the bare Enter above answered it and the tab died
        // on launch with nothing but `[process exited]`. Every box folder is
        // new, which is where this surfaced, but a freshly created project hits
        // it just as hard. The trust decision is the user's alone: when the
        // question is coming, leave the tab entirely alone and skip the rename
        // (the next tab in that folder gets it, once they have answered).
        const submittableTab = async (): Promise<boolean> => {
          if (!isClaudeCommand(cmd)) return true;
          try {
            // The scope decides which `.claude.json` the spawn reads — the
            // fence's staged copy carries trust Tabtivity recorded, the host
            // file does not — so the probe needs it, not just the folder.
            // A remote project's tab runs Claude on its host, whose own
            // `.claude.json` answers: the host is named so the backend asks it.
            return await invoke<boolean>("claude_folder_trusted", {
              cwd,
              projectId: projectId ?? null,
              sandbox,
              localOnly,
              remoteHost: remoteHostId ?? null,
              // A tab on its machine's model server runs in its own home there.
              hostModel: hostRuntimeKey !== "null" ? true : null,
            });
          } catch {
            // An older backend does not expose the probe — preserve the
            // previous behavior rather than silently dropping the rename.
            return true;
          }
        };
        void submittableTab().then((submittable) => {
          if (cancelled) return;
          if (!submittable) {
            initialInputPending.current = false;
            releaseHeldInput(false);
            return;
          }
          typeWhenReady();
        });
      }
    });

    // How far this lifecycle's launch got, for the silent-start notice below.
    let spawnState: "pending" | "spawned" | "failed" = "pending";
    let exited = false;

    unlistenExit.current = onTerminalExit(id, () => {
      exited = true;
      writeTerm("\r\n\x1b[33m[process exited]\x1b[0m\r\n");
    });

    const setupAndSpawn = async () => {
      // #42: an attach-only terminal (detached window) must NEVER spawn the PTY.
      // The PTY already exists, spawned by the main window's pane; pty_spawn with
      // a duplicate id would kill+respawn it, destroying scrollback / the agent
      // session. We only subscribe to the broadcast output/input by id.
      if (attachOnly || waking) {
        // A waking pane takes the PTY over from its sleeping predecessor (§5.3).
        // Gone meanwhile (the tab closed, its PTY killed): nothing to attach to.
        if (waking) {
          if (!takeAsleepPty(id)) return;
          ownsPty = true;
          spawnState = "spawned";
        }
        // …but it does ask for what the terminal has already shown (#235). The
        // backend keeps a bounded tail of everything it routed for this PTY, so
        // a freshly popped-out shell renders its history instead of a blank
        // pane that stays blank until the program next draws. Prepended to
        // whatever streamed after the snapshot boundary, then trimmed to the
        // same cap the buffer uses. Byte ranges discard events already included
        // in the snapshot (including an overlapping replay); all of it still
        // goes through `flushPending`'s query guard like every other late write.
        let tail = "";
        let snapshotEnd: number | undefined;
        // Register this view before taking the snapshot: a popout hears only
        // the PTYs it has a view of (`streamEventName`), so a chunk emitted
        // between the snapshot and a later registration would never reach it.
        // Registered first, every later chunk lands in `historyOutput`, and the
        // byte ranges drop whatever the snapshot already holds.
        const viewSeq = ++viewerUpdateSeq.current;
        try {
          await invoke("pty_set_visible", { id, viewerId, visible, updateSeq: viewSeq });
        } catch {
          // An older backend: the visibility effect registers the view instead.
        }
        if (cancelled) return;
        try {
          // A wake reads the sleeping route's longer tail, cut at its last
          // full clear, and ends the route's sleep (`route_wake_scrollback`).
          const snapshot = await invoke<string | PtyScrollback>(
            "pty_scrollback",
            waking ? { id, wake: true } : { id },
          );
          if (typeof snapshot === "string") {
            // Backend-stale development session: retain the old response shape.
            tail = snapshot;
          } else if (snapshot) {
            tail = snapshot.data;
            snapshotEnd = snapshot.endOffset;
            // It ended while the pane slept, when no pane listened for the
            // exit: say so where the live pane would have.
            if (waking && snapshot.exited && !exited) {
              exited = true;
              tail += "\r\n\x1b[33m[process exited]\x1b[0m\r\n";
            }
          }
        } catch {
          // An older backend has no such command — open blank, as before.
        }
        if (cancelled) return;
        // Attached, the program is already up: the main window spawned it
        // and saw its terminal-ready, which this view never hears.
        terminalReadySeen.current = true;
        const live = historyOutput
          .map((chunk) => outputAfterScrollback(chunk.data, chunk.range, snapshotEnd))
          .join("");
        if (tail || live) {
          pendingOutput.current = tail + live + pendingOutput.current;
          if (pendingOutput.current.length > PENDING_OUTPUT_CAP * 2) {
            pendingOutput.current = pendingOutput.current.slice(-PENDING_OUTPUT_CAP);
            catchUpLost = true;
          }
          if (firstOutputAt.current === null) firstOutputAt.current = Date.now();
          // A re-adopted tab's whole TUI can arrive as this one restored
          // snapshot and never produce another live chunk. That is real output
          // from a started agent, so it arms scheduling like any other — without
          // this, an attached tab that stays quiet was permanently undeliverable.
          armScheduledReady();
        }
        historyPending = false;
        if (openedRef.current && visibleRef.current) flushPending();
        return;
      }

      // A PTY parked by a sleeping pane under a different spawn identity: this
      // mount replaces it, as the effect re-running on that change would have
      // (kill, then spawn).
      killAsleepPty(id);

      // Register this view with the visible-only output router *before* starting
      // the child. The ordinary visibility effect below also keeps that state in
      // sync after mount, but effects run after this one and its IPC call is not
      // ordered against a very short-lived process. Without this handshake, a
      // CLI that prints an error and exits immediately (OpenClaw rejecting an
      // unsupported Node version is one example) can finish while no view is
      // registered: `route_close` drops its buffered output and the tab is left
      // as an empty pane. Waiting for the router acknowledgement makes the
      // spawn/output lifetime start with a concrete recipient.
      const updateSeq = ++viewerUpdateSeq.current;
      try {
        await invoke("pty_set_visible", { id, viewerId, visible, updateSeq });
      } catch {
        // Output routing is an optimization. Preserve the normal spawn path if
        // an older backend does not expose the registration command.
      }
      if (cancelled) return;

      // A (re)spawn is a new program: wipe what the activity store recorded
      // about the previous occupant of this id, so a reopened project's resume
      // replay can't ride an old input stamp into a "working"/"done" glow.
      notePtySpawn(id);
      forgetInputFrom(id);
      // A shell tab Tabtivity opened to run something — a program of its own
      // (`git clone`, an install's `bash`) or a line it types (a script's Run)
      // — was asked for by whoever opened it, so it is commanded from its spawn,
      // like a plain shell once a command is typed into it. The typed line would
      // stamp it too, but a program has nothing to type, and a remount whose
      // line was already typed (`claimInitialInput`) types nothing again: both
      // stayed unstamped and never wore the running ▶.
      if (kind === "shell" && (cmd || initialInput)) noteUserInput(id);
      const spawn = async () => {
        // A new attempt: whatever the session host said about the last one is over.
        clearSessionHostState(id);
        clearContainerNotice(id);
        if ((kind === "agent" || kind === "local_agent") && !attachOnly && (tmuxSession || tmuxAttach)) {
          const owner = splitPtyId(id)?.scope;
          // A workspace identity is required for self-targeted MCP grants.
          // An older backend can still launch the agent without that lane.
          if (owner) await useTabsStore.getState().persistScope(owner, "").catch(() => {});
          if (cancelled) return;
        }
        const spawned = await invoke<{ named?: boolean; interrupted?: boolean; attached?: boolean; resting?: boolean; turn?: "working" | "decision"; checkpointKey?: string; mcpStale?: boolean } | null>("pty_spawn", {
          // A pane not shown yet has no terminal: xterm's own default size, the
          // one an unfitted terminal reported here before; the first fit resizes.
          opts: { id, cmd, args, env, cwd, cols: term?.cols ?? 80, rows: term?.rows ?? 24, local_only: localOnly, sandbox, agent: kind === "agent" || kind === "local_agent", project_id: projectId ?? null, schedule_target_id: scheduleTargetId ?? null, remote_host_id: remoteHostId ?? null, tmux_session: tmuxSession ?? null, tmux_attach: tmuxAttach ?? null, host_bound_uid: hostBoundUid ?? null, local_model: kind === "local_agent", local_runtime: localRuntime, ...(userStarted ? { user_started: true } : {}), ...hostRuntimeOpts(hostRuntimeKey), host_session: hostSession, api_key: apiKey, assistant: JSON.parse(assistantKey) as AssistantLaunch | null, login: JSON.parse(loginKey) as LoginTarget | null },
          sessionName: launchName,
        });
        // The view went while `pty_spawn` was out. Its cleanup's `pty_kill` ran
        // before this PTY existed, so a CLOSED tab (gone from the store — not a
        // relaunch, which reuses the id and spawns again) would leave it
        // running: end it here, and on Windows the host session a local agent
        // tab minted, which nothing would ever reattach. A popout taking the
        // tab over, a dialog terminal and a sleeping pane keep theirs.
        if (cancelled) {
          const parts = splitPtyId(id);
          const closed = !!parts && !(useTabsStore.getState().tabsByScope[parts.scope] ?? []).some((t) => t.key === parts.key);
          if (closed && !attachOnly && !isDetachedPtyId(id) && !persistOnUnmount && !asleepPty(id)) {
            invoke("pty_kill", { id }).catch(() => {});
            if (IS_HOST_WINDOWS && (kind === "agent" || kind === "local_agent") && tmuxSession && !tmuxAttach) {
              invoke("local_tmux_kill", { session: tmuxSession }).catch(() => {});
            }
          }
          return;
        }
        // An older backend answers nothing: `named` absent types the line as before.
        launchAttached = spawned?.attached === true;
        launchNamed = spawned?.named === true || launchAttached;
        if (launchNamed) releaseHeldInput(true);
        // A reattach whose agent kept the earlier run's MCP port and tokens
        // (`stores/agents/mcpStale`); a joined PTY answers nothing about it.
        if (!launchAttached && !attachOnly) noteMcpStale(id, spawned?.mcpStale === true);
        // The tab's last run died mid-turn (a quit or crash): mark it
        // interrupted, as its resumed transcript will say.
        if (spawned?.interrupted === true) noteTurnCutOff(id);
        // Its last run finished its turn: the agent is at its composer, and
        // the conversation a resume or reattach repaints is not a question.
        if (spawned?.resting === true) noteAgentResting(id);
        // It only reattached a session whose agent is mid-turn right now (the
        // headless owner kept it running while no window was open): the turn
        // its hooks last reported, which the watcher will not repeat.
        if (spawned?.turn === "working" || spawned?.turn === "decision") noteLiveTurn(id, spawned.turn);
        // Per-turn checkpoints: the key this window names the tab's by
        // (`lib/agents/checkpoints`); a joined client's PTY gets none.
        const launchUid = env?.[envName("TAB_UID")];
        if (launchUid && !launchAttached) {
          noteCheckpointKey(launchUid, spawned?.checkpointKey);
          if (spawned?.checkpointKey) void useCheckpointsStore.getState().refresh(launchUid);
        }
      };
      try {
        await spawn();
        spawnState = "spawned";
        ownsPty = true;
      } catch (e) {
        // Every branch below either prints why or asks the user first, so a
        // silent-start notice would only talk over it.
        spawnState = "failed";
        if (cancelled) return;
        // **The AI switch's refusal, made a wait** (`lib/aiSwitch.ts`). An
        // agent tab opened or restored while AI is off says so and starts the
        // moment AI is back on — the same spawn, nothing to click in the tab.
        // A retry refused again waits again: the switch went back off, or the
        // backend read `settings.json` before the write this store already
        // shows had landed (then a growing pause, not a tight loop).
        if (isAiOffRefusal(e)) {
          writeTerm(`\r\n\x1b[33m[${aiOffWaitingTextRef.current()}]\x1b[0m\r\n`);
          let pause = 300;
          for (;;) {
            if (!(await whenAiOn(aiWait.signal)) || cancelled) return;
            try {
              await spawn();
              spawnState = "spawned";
              ownsPty = true;
              return;
            } catch (retryErr) {
              if (cancelled) return;
              if (!isAiOffRefusal(retryErr)) {
                writeTerm(spawnErrorNote(retryErr));
                reportSessionHostSpawnError(id, retryErr);
                if (sandbox && projectId) reportContainerSpawnError(id, projectId);
                return;
              }
              await new Promise((resolve) => setTimeout(resolve, pause));
              pause = Math.min(pause * 2, 5000);
              if (cancelled) return;
            }
          }
        }
        // **The HPC tag's refusal, made actionable** (G.24). `pty_spawn` dials the
        // host before wrapping a remote tab, and on a machine tagged HPC it
        // refuses with `hpc_mode`'s sentinel — deliberately, because it receives
        // identical options for a tab *restored at relaunch* (nobody asked for
        // that) and for a click. The backend's own comment says the frontend
        // should "offer connect and open"; nothing did, so the raw
        // `TABTIVITY_HPC_GUARD connect user@host:22` was printed into the pane.
        //
        // Connecting the project is what actually lifts the refusal: the pool
        // holds a standing authorization once it is up
        // (`services::remote::connect_host`), which is the only distinction this
        // seam can make. So the retry is connect-then-spawn, not a flag.
        // **A fence-less platform's refusal, made a one-time question.** On
        // Windows `pty_spawn` refuses every local agent until the user has
        // accepted, once, that agents there run with their full rights
        // (`agent_fence::PlatformUnaccepted`). Every tab refused at the same
        // moment — a restored session — shares the one prompt; accepting
        // persists the answer, and the retry is the same spawn.
        if (unfencedPlatformRefusal(e)) {
          const accepted = await useUnfencedPlatformStore.getState().request();
          if (cancelled) return;
          if (!accepted) {
            writeTerm(`\r\n\x1b[33m[${unfencedDeclinedTextRef.current()}]\x1b[0m\r\n`);
            return;
          }
          try {
            await spawn();
            spawnState = "spawned";
            ownsPty = true;
          } catch (retryErr) {
            if (!cancelled) {
              writeTerm(spawnErrorNote(retryErr));
              reportSessionHostSpawnError(id, retryErr);
              if (sandbox && projectId) reportContainerSpawnError(id, projectId);
            }
          }
          return;
        }
        const refusal = hpcGuardRefusal(e);
        if (!refusal) {
          writeTerm(spawnErrorNote(e));
          reportSessionHostSpawnError(id, e);
          if (sandbox && projectId) reportContainerSpawnError(id, projectId);
          return;
        }
        const ok = await useHpcGuardStore.getState().request(refusal.kind, refusal.target);
        if (cancelled) return;
        if (!ok) {
          // Backing out is an answer, not a failure — say what did not happen and
          // how to get it, rather than leaving a blank pane.
          writeTerm(
            `\r\n\x1b[33m[${refusal.target} is tagged as a cluster login node, so this tab did not connect.\r\n` +
              `Connect the project from its pill to open tabs on it.]\x1b[0m\r\n`,
          );
          return;
        }
        try {
          await invoke("remote_connect", {
            projectId: projectId ?? null,
            hostId: remoteHostId ?? null,
            password: null,
          });
          if (cancelled) return;
          await spawn();
          // Through: the silent-start notice speaks for this tab as for any
          // other spawned one (it stayed "failed" — no notice — before).
          spawnState = "spawned";
          ownsPty = true;
        } catch (retryErr) {
          if (!cancelled) {
            writeTerm(spawnErrorNote(retryErr));
            reportSessionHostSpawnError(id, retryErr);
            if (sandbox && projectId) reportContainerSpawnError(id, projectId);
          }
        }
      }
    };

    // React Strict Mode deliberately runs an effect setup → cleanup → setup cycle
    // on an initial development mount. Starting a PTY synchronously in the first
    // setup made the second one replace it under the same id; replacement reaps
    // the first child with SIGTERM. Most CLIs exit quietly, but Antigravity logs
    // that signal as a scary raw gRPC error in the terminal it is about to
    // resume. Defer the actual spawn by one microtask: Strict Mode's synthetic
    // cleanup marks this lifecycle cancelled before the task runs, leaving only
    // the real setup to create the PTY. A genuine quick unmount gets the same
    // safe outcome (no process was ever started).
    //
    // The launch holds the pane awake until it is through (§5.3): a pane put
    // to sleep with `pty_spawn` still out (a container starting, a dialog
    // waiting on the user) has nobody to own the PTY that spawn then creates,
    // and its wake would kill that program and start another.
    let spawnHeld = false;
    const holdForSpawn = (on: boolean) => {
      if (on === spawnHeld) return;
      spawnHeld = on;
      sleepHoldRef.current?.(spawnHoldToken, on);
    };
    //
    // A launch that ended without a PTY (a spawn error, a declined HPC or
    // unfenced-platform question) keeps the hold: a woken pane would spawn
    // again on its own — and ask again — and the error printed here would be
    // gone. The pane stays loaded with its error until the user relaunches
    // the tab (a new lifecycle) or closes it; the cleanup lifts the hold.
    queueMicrotask(() => {
      if (cancelled) return;
      if (!attachOnly && !waking) holdForSpawn(true);
      void setupAndSpawn().finally(() => {
        if (ownsPty || cancelled) holdForSpawn(false);
        // No PTY, so no `terminal-exit` will ever say this launch is over: say
        // it here (a root login tab's dedupe mark waits on one or the other).
        else if (spawnState === "failed") noteTerminalSpawnFailed(id);
      });
    });

    // A launch that never completes leaves the pane blank with nothing to say
    // why — the output-router handshake or `pty_spawn` itself simply never
    // resolves, and on a light theme the pane is plain white (a "+ OpenCode" tab,
    // 2026-09-15, whose program never started). So a tab that owns its launch
    // and has shown nothing after SILENT_START_MS says which of the two it is.
    // Attach-only views spawn nothing and are excluded. Output is judged by this
    // view's own stream, and — once the spawn is through, so a previous
    // occupant's stamp cannot count — by the activity digests a hidden pane gets
    // instead of a stream. Fires once.
    if (!attachOnly && !waking) {
      silentStartTimer.current = setTimeout(() => {
        silentStartTimer.current = null;
        if (cancelled) return;
        const notice = silentStartNotice({
          spawn: spawnState,
          sawOutput:
            firstOutputAt.current !== null ||
            (spawnState === "spawned" && lastPtyOutputAt(id) !== undefined),
          exited,
        });
        if (!notice) return;
        writeTerm(`\r\n\x1b[33m[${silentStartTextRef.current(notice, terminalProgramLabel(cmd))}]\x1b[0m\r\n`);
      }, SILENT_START_MS);
    }

    // Resize observer — handles container-level resizes (e.g. panel open/close)
    // and the hidden→visible transition (display:none→flex changes the box from
    // zero to its measured size, which fires the observer). While still unopened
    // this opens the terminal once it gains a layout box; afterwards it refits.
    // The PTY is told the new size on a trailing debounce: a drag of the
    // splitter or a window resize refits on every frame, and each refit sent
    // an IPC round trip plus a SIGWINCH the program answered with a full
    // repaint. xterm's own fit stays immediate (the pane must look right at
    // once); only the last size of a burst reaches the PTY. The teardown
    // flushes whatever is pending so the final size is never lost.
    let resizeTimer: ReturnType<typeof setTimeout> | null = null;
    let pendingResize: { cols: number; rows: number } | null = null;
    const flushResize = () => {
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = null;
      const size = pendingResize;
      pendingResize = null;
      if (!size) return;
      notePtyResize(id);
      invoke("pty_resize", { id, cols: size.cols, rows: size.rows }).catch(() => {});
    };
    const queueResize = (cols: number, rows: number) => {
      pendingResize = { cols, rows };
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(flushResize, PTY_RESIZE_DEBOUNCE_MS);
    };
    const doFit = () => {
      if (!openedRef.current) {
        tryOpen();
        return;
      }
      if (fitRef.current && termRef.current && hasLayout()) {
        // A re-shown pane holds whatever streamed while it was hidden
        // (writeTerm buffers past a hidden pane's xterm) — flush it in the
        // same beat the pane regains its layout, before the refit, so the
        // catch-up isn't waiting on the next live chunk to drain it.
        if (visibleRef.current) {
          restoreRenderer();
          flushPending();
        }
        fitRef.current.fit();
        noteFit(termRef.current.cols, termRef.current.rows);
        queueResize(termRef.current.cols, termRef.current.rows);
      }
    };
    doFitRef.current = doFit;
    const ro = new ResizeObserver(doFit);
    if (containerRef.current) ro.observe(containerRef.current);

    // Window resize listener — WebKitGTK doesn't reliably fire ResizeObserver
    // for viewport-level changes (maximize, fullscreen toggle).
    window.addEventListener("resize", doFit);

    // Open watchdog (the "black agent tab" gate, esp. Windows/WebView2).
    // tryOpen() only runs from the ResizeObserver and the `visible` effect. When
    // a pane goes display:none → flex while `visible` was already true, the only
    // trigger is the ResizeObserver firing on that box change — and WebView2
    // occasionally drops that callback. The PTY has already spawned and is
    // buffering its output into pendingOutput, but xterm never opens, so the
    // pane stays black AND unresponsive (no open → no focus → keystrokes go
    // nowhere). This bounded poll guarantees we keep attempting tryOpen while the
    // pane is visible-but-unopened, so it can never get stuck closed. It costs a
    // few cheap ticks at mount, stops the instant the terminal opens, and is
    // capped by a wall-clock deadline so it can't spin forever (a legitimately
    // hidden pane is opened by the `visible` effect when it is next shown).
    const OPEN_WATCH_INTERVAL_MS = 150;
    const OPEN_WATCH_DEADLINE_MS = 8000;
    const watchStart = Date.now();
    const watchOpen = () => {
      openWatchTimer.current = null;
      if (cancelled || openedRef.current) return;
      if (visibleRef.current) tryOpen();
      if (openedRef.current || Date.now() - watchStart >= OPEN_WATCH_DEADLINE_MS) return;
      openWatchTimer.current = setTimeout(watchOpen, OPEN_WATCH_INTERVAL_MS);
    };
    openWatchTimer.current = setTimeout(watchOpen, OPEN_WATCH_INTERVAL_MS);

    // Agent-pane zoom: Ctrl+wheel scales the font; a window event keeps every
    // other open agent pane in sync with the shared level. Both are no-ops for
    // non-agent shells. The wheel listener is non-passive so it can preventDefault.
    // It listens in the capture phase and keeps the wheel from xterm: xterm 6's
    // scrollable element stops every wheel it gets — scrolling the buffer, or
    // sent to the program as a Ctrl+wheel report — so a listener on the way
    // back up never heard one, and Ctrl+wheel stopped zooming.
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      e.stopPropagation();
      const cur = termRef.current?.options.fontSize ?? DEFAULT_FONT_SIZE;
      applyFontSize(cur + (e.deltaY < 0 ? 1 : -1), true);
    };
    // Typed as the global EventListener because the `Event` identifier is shadowed
    // here by Tauri's generic Event<T> import.
    const onZoomEvent: EventListener = (e) => {
      const size = (e as CustomEvent<number>).detail;
      if (typeof size === "number") applyFontSize(size, false);
    };

    // The pane mouse gestures (see `agentMouseDownAction`): a plain drag selects
    // even while the program holds the mouse — in every pane, since each local tab
    // sits in a `mouse on` tmux — and in agent panes a double-click pastes. Bound on the CONTAINER in the capture phase, which is the only place
    // that runs before xterm's own listeners — they sit on the terminal element
    // it creates *inside* this container — so a "paste" press can be taken away
    // from the selection service entirely and a "select" press can be handed to it
    // wearing the modifier it looks for.
    // Set by a right-click that copied: the `contextmenu` event that follows it
    // belongs to that click and must neither open a menu nor reach xterm.
    let swallowContextMenu = false;
    const onMouseDownCapture = (e: MouseEvent) => {
      if (fromSignInCard(e) || !term) return;
      swallowContextMenu = false;
      // Right-click on selected text copies it and clears the highlight — the
      // Windows Terminal / PuTTY gesture. With nothing selected the press goes
      // on as before (to the program, which in Claude Code pastes).
      if (e.button === 2 && (keySelect || term.hasSelection())) {
        e.preventDefault();
        e.stopPropagation();
        swallowContextMenu = true;
        if (keySelect) {
          copyKeySelect();
        } else {
          const sel = copyableSelection(term, columnSelect);
          term.clearSelection();
          if (sel) copyToClipboard(sel);
        }
        return;
      }
      // Any other press hands selecting back to the mouse.
      leaveKeySelect();
      // A plain double-click on a link copies it, and only that: no open, no
      // word selection, no agent-pane paste.
      if (hoveredLink && e.button === 0 && e.detail === 2 && !(e.shiftKey || e.ctrlKey || e.altKey || e.metaKey)) {
        e.preventDefault();
        e.stopPropagation();
        cancelLinkOpen();
        invoke("copy_text_to_clipboard", { text: hoveredLink })
          .then(() => useProjectsStore.setState({ switchToast: linkCopiedRef.current }))
          .catch(() => {});
        return;
      }
      const action = agentMouseDownAction(e, term.modes.mouseTrackingMode !== "none", zoomable);
      if (e.button === 0 && action !== "paste") {
        // Read before the "select" branch below re-defines a modifier on the
        // event: Alt is what makes xterm draw a column selection.
        columnSelect = e.altKey;
        mouseModeGuard?.beginDrag();
      }
      if (action === "paste") {
        e.preventDefault();
        e.stopPropagation();
        term.focus();
        pasteClipboard();
      } else if (action === "select") {
        // The event object is what xterm reads the modifier off, so re-defining
        // the property on it is enough; nothing else in this window sees the
        // event afterwards.
        Object.defineProperty(e, FORCE_SELECTION_MODIFIER, { get: () => true });
      }
    };
    // On the document, not the container: a drag that ends outside the pane (the
    // usual way to grab the last line) releases there. A lost window focus ends
    // it too, so a release the webview never saw cannot hold mouse modes back.
    const onDocMouseUp = () => mouseModeGuard?.endDrag();
    // Every pane, not just agent ones: whichever program grabbed the mouse owns
    // the right-click (see `suppressNativeContextMenu`). The element is captured
    // here so the cleanup detaches both listeners from the node it attached to.
    // Capture phase, so the menu of a copying right-click is kept from xterm's
    // own handler (which would re-select the word under the pointer) as well.
    const contextMenuTarget = containerRef.current;
    const onContextMenu = (e: MouseEvent) => {
      if (fromSignInCard(e)) return;
      if (swallowContextMenu) {
        swallowContextMenu = false;
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (term && suppressNativeContextMenu(e, term.modes.mouseTrackingMode !== "none")) e.preventDefault();
    };
    contextMenuTarget?.addEventListener("contextmenu", onContextMenu, true);
    // A selection must survive the pointer resting on the pane. While the
    // program tracks all motion (an agent TUI's hover), xterm reports every
    // buttonless move to it as user input — and user input clears the
    // selection, so a drag's highlight vanished as soon as the mouse moved on.
    // Such moves are held back from xterm while text is selected; the program
    // misses hover only until the selection is copied, typed over or clicked away.
    const onMouseMoveCapture = (e: MouseEvent) => {
      if (term && e.buttons === 0 && term.modes.mouseTrackingMode === "any" && (keySelect || term.hasSelection())) {
        e.stopPropagation();
      }
    };
    contextMenuTarget?.addEventListener("mousemove", onMouseMoveCapture, true);

    contextMenuTarget?.addEventListener("mousedown", onMouseDownCapture, true);
    if (zoomable) {
      containerRef.current?.addEventListener("wheel", onWheel, { passive: false, capture: true });
      window.addEventListener(AGENT_ZOOM_EVENT, onZoomEvent);
    }
    document.addEventListener("mouseup", onDocMouseUp);
    window.addEventListener("blur", onDocMouseUp);

    return () => {
      cancelled = true;
      aiWait.abort();
      holdForSpawn(false);
      clearPtyInput(id);
      if (initialEnterTimer.current) clearTimeout(initialEnterTimer.current);
      if (holdInputTimer) clearTimeout(holdInputTimer);
      if (scheduledSettleTimer.current) clearTimeout(scheduledSettleTimer.current);
      unregisterScheduled?.();
      if (openWatchTimer.current) clearTimeout(openWatchTimer.current);
      if (silentStartTimer.current) clearTimeout(silentStartTimer.current);
      // The size a resize burst was still holding back: an attach-only or
      // persisted PTY keeps running, and must not keep a stale geometry —
      // nor the narrower width a repaint nudge is holding.
      if (repaintTimer) restoreWidth();
      flushResize();
      // Everything registered on the terminal (link providers, the OSC 52
      // handler, the mouse-mode guard, the sign-in watch), none when the pane
      // was never shown and so never built one.
      for (const disposable of termDisposables.splice(0).reverse()) {
        try {
          disposable.dispose();
        } catch {
          /* already gone with a torn-down terminal */
        }
      }
      setPathHover(null);
      cancelLinkOpen();
      if (signInScanTimer) clearTimeout(signInScanTimer);
      window.removeEventListener("resize", doFit);
      contextMenuTarget?.removeEventListener("contextmenu", onContextMenu, true);
      contextMenuTarget?.removeEventListener("mousemove", onMouseMoveCapture, true);
      contextMenuTarget?.removeEventListener("mousedown", onMouseDownCapture, true);
      if (zoomable) {
        containerRef.current?.removeEventListener("wheel", onWheel, true);
        window.removeEventListener(AGENT_ZOOM_EVENT, onZoomEvent);
      }
      document.removeEventListener("mouseup", onDocMouseUp);
      window.removeEventListener("blur", onDocMouseUp);
      ro.disconnect();
      doFitRef.current = null;
      applyRendererRef.current = null;
      rendererVisibilityRef.current = null;
      if (releaseTimer) clearTimeout(releaseTimer);
      unlistenOutput.current?.();
      unlistenReplay.current?.();
      unlistenReady.current?.();
      unlistenExit.current?.();
      unlistenOutput.current = null;
      unlistenReplay.current = null;
      unlistenReady.current = null;
      unlistenExit.current = null;
      // #42: do NOT kill the PTY on unmount when (a) this is an attach-only
      // viewer (the detached window — the main pane owns it), or (b) this pane is
      // unmounting *because its tab was just detached* into a popped-out window
      // (the detached attach-only viewer is now reading this PTY; killing it
      // would leave that window a dead black pane). Only a real close tears it
      // down. (c) `persistOnUnmount` — a dialog-embedded connection terminal
      // whose tunnel/login must outlive the dialog.
      //
      // (d) Sleeping tabs (§5.3): this pane is being put to sleep — the pane
      // layer marked its PTY asleep in the render that unmounts it. The PTY
      // keeps running; what the next owner needs is parked, including a
      // stand-in for the scheduled-input registration, so a scheduled prompt,
      // steering or the phone still reaches the sleeping agent. A lifecycle
      // that never owned the PTY (Strict Mode's synthetic cleanup of a waking
      // mount) leaves the parked entry as it is.
      if (!attachOnly && asleepPty(id)) {
        if (ownsPty) {
          const bracketed = term?.modes.bracketedPasteMode === true;
          const ready = terminalReadySeen.current;
          const quiet = () => {
            const last = lastPtyOutputAt(id);
            return last !== undefined && Date.now() - last >= SCHEDULED_SETTLE_MS;
          };
          parkPty(id, {
            spawnKey,
            ready,
            firstOutputAt: firstOutputAt.current,
            settled: settledOnce,
            release: inputTargetId
              ? registerScheduledAgentInput(inputTargetId, {
                  ptyId: id,
                  ready: () => ready && quiet(),
                  started: () => settledOnce || (agentDeliveryTurn(id)?.startedAt ?? 0) >= lifecycleAt || (ready && quiet()),
                  bracketedPaste: () => bracketed,
                  agent: cmd,
                  recordAuthorizedInput: () => {
                    noteUserInput(id);
                    countSubmit();
                  },
                  noteInput: () => noteUserInput(id),
                })
              : null,
          });
        }
      } else if (!attachOnly && !isDetachedPtyId(id) && !persistOnUnmount) {
        invoke("pty_kill", { id }).catch(() => {});
        clearSessionHostState(id);
        clearContainerNotice(id);
        // Drop the captured agent-task title so a closed tab's summary can't
        // linger against a future tab that reuses the key. Through the shared
        // parser: splitting on every colon left a box tab's key as
        // `<boxId>:<tabKey>`, which matched no stored title and so cleared none.
        useAgentTaskStore.getState().clearTabTitle(splitPtyId(id)?.key ?? id);
      }
      // xterm tears itself down by walking a flat list of disposables with no
      // try/catch of its own (`Disposable.dispose()`), and the disposable that
      // lifts the terminal's element back out of the DOM is the LAST one its
      // constructor registers — so a single throwing entry ahead of it (a
      // renderer whose context is already gone, an addon disposed twice) aborts
      // the walk and strands the element in our container. Unguarded, that throw
      // also escaped this cleanup and skipped the three ref retirements below,
      // leaving `openedRef` true against a dead terminal. Contain it: the
      // teardown is best-effort, the invariant it protects is not.
      try {
        term?.dispose();
      } catch {
        /* a renderer/addon that was already gone; the refs below still matter */
      }
      // Whatever dispose managed, the container must end up without an xterm
      // — it is the node the NEXT lifecycle opens into (see the sweep in
      // `tryOpen`). The cards portaled into it stay: they are React's.
      if (containerRef.current) sweepXtermElements(containerRef.current);
      // Retire the lifecycle refs WITH the terminal they describe. Every guard in
      // this file asks one of these three whether there is a terminal to touch
      // (`openedRef` in the focus effect, `termRef` in the theme effect, both in
      // `doFit`), and a disposed xterm answers none of them for itself — it keeps
      // its object identity while tearing its renderer down, so a call that
      // arrives afterwards fails inside xterm with
      // "undefined is not an object (evaluating 'this._renderer.value.dimensions')"
      // rather than being refused. That is not hypothetical: this effect re-runs
      // whenever the spawn deps change (an agent mode flip, a container toggle,
      // a host switch) and unmounts on every tab close, while `colorScheme`,
      // focus and zoom are all driven from OUTSIDE it — so a theme or focus
      // change landing in the same tick as a teardown reached a dead terminal.
      // It was the single most common error in the crash log, thrown on every
      // launch as restored tabs settled. Clearing here restores the invariant the
      // guards assume: these refs describe a LIVE terminal or nothing.
      termRef.current = null;
      if (term) unregisterTerminal(id, term);
      term = null;
      fitRef.current = null;
      openedRef.current = false;
    };
  }, [id, cmd, cwd, initialInput, loginKey, argsKey, envKey, localOnly, sandbox, projectId, remoteHostId, tmuxSession, tmuxAttach, hostBoundUid, localRuntime, hostRuntimeKey, hostSession, apiKey, assistantKey, attachOnly, zoomable, persistOnUnmount, declaredKind, scheduleTargetId, inputTargetId, relaunchSeq]);

  // Re-theme a LIVE, OPEN terminal. Both halves of that guard are load-bearing,
  // and `termRef.current` alone was neither: assigning `options.theme` makes
  // xterm refresh through its renderer, and the renderer exists only between
  // `open()` and `dispose()`. Outside that window it throws
  // "undefined is not an object (evaluating 'this._renderer.value.dimensions')".
  // The closed case is the one that fired on every launch: `colorScheme` comes
  // from settings, which load a few seconds AFTER the restored tabs mount, so the
  // scheme arriving flipped this effect over a whole layout's worth of terminals
  // that had been constructed but not yet opened (hidden tabs, panes still
  // waiting on a layout box). `tryOpen` applies the scheme on open instead, so
  // skipping a closed terminal here costs nothing.
  useEffect(() => {
    if (openedRef.current && termRef.current) {
      termRef.current.options.theme = terminalTheme(colorScheme);
    }
  }, [colorScheme]);

  // Re-pick the renderer of a LIVE, OPEN terminal when the WebGL flag moves —
  // which includes settings simply arriving: they load a few seconds after the
  // restored tabs mount, so a pane opened before that read the flag as off and
  // would otherwise stay on the DOM renderer for the whole session. The ref is
  // null (or its closure self-guards on openedRef) outside the open()..dispose()
  // window, so a closed terminal is skipped exactly as the theme effect skips it.
  useEffect(() => {
    applyRendererRef.current?.(webglWanted);
  }, [webglWanted]);

  // Apply the scrollback cap to a LIVE terminal when the setting (or settings
  // arriving after the tab mounted) moves it. Not a spawn dep: the PTY and its
  // program are untouched. Shrinking trims the buffer at once; a terminal not
  // built yet reads the ref in `buildTerm`.
  useEffect(() => {
    const term = termRef.current;
    if (term && term.options.scrollback !== scrollbackRows) term.options.scrollback = scrollbackRows;
  }, [scrollbackRows]);

  // Open (first time) or re-fit when the pane becomes visible or its cell
  // geometry changes (grid layout switches). The container ResizeObserver covers
  // most resizes, but a hidden→visible transition doesn't always fire it, so
  // drive the open/fit logic explicitly here.
  useEffect(() => {
    // Re-load a released renderer before the refit paints (show), or arm the
    // release of a pane that just went hidden.
    rendererVisibilityRef.current?.(visible);
    if (visible) doFitRef.current?.();
  }, [visible, id]);

  // Visible-only streaming: report pane visibility so the backend can stop
  // emitting a hidden pane's output over IPC entirely (it buffers in Rust and
  // condenses throttled digests (`terminal-activity-batch`) for the pills;
  // the buffer comes back as one `terminal-replay` when the pane is shown).
  // Each mounted view owns a stable token. Cleanup removes only that view, so a
  // hidden main pane can never silence a visible detached pane (or vice versa).
  useEffect(() => {
    const updateSeq = ++viewerUpdateSeq.current;
    invoke("pty_set_visible", { id, viewerId, visible, updateSeq }).catch(() => {});
  }, [id, viewerId, visible]);

  useEffect(() => {
    return () => {
      const updateSeq = ++viewerUpdateSeq.current;
      // `sleeping`: the pane goes to sleep with its PTY running (§5.3), so the
      // route keeps the longer tail and outlives the program for the wake.
      const sleeping = !attachOnly && !!asleepPty(id);
      invoke("pty_remove_view", { id, viewerId, updateSeq, sleeping }).catch(() => {});
    };
  }, [id, viewerId, attachOnly]);

  // The Reader over an agent pane (`TerminalReaderView`): offered only for a
  // CLI whose transcript Tabtivity reads. `usePaneTab`: a popout's tabs store
  // holds no tabs. Every view of the tab offers it: an attach-only one (a
  // popout, the root console, an overlay's docked column, Tabby) is where the
  // tab is drawn while its owning pane stands down, and the composer types
  // through the owner's input registration (`scheduledAgentInput`).
  const readerIds = splitPtyId(id);
  const readerTab = usePaneTab(readerIds?.scope, readerIds?.key);
  // A tab on a remote project's host: its conversation is read off that host.
  const readerOnHost = !localOnly && !!remoteHostId;
  const readerAvailable = readerOffered(readerTab, readerOnHost);
  const readerAgent = readerTab ? readerAgentOf(readerTab) : cmd;
  const readerPreferred = useReaderOpen(readerAgent, readerAvailable);
  const readerTopBar = readerAvailable && !readerAlways;
  /** This pane's Diffs or Files tab: the pane's own, unlike the Chat/Terminal
   * choice (per CLI) — a full-pane view must not take over every pane of the
   * CLI, nor a Tabby chat, which has no tabs to leave it by. Never remembered. */
  const [panelPicked, setPanelPicked] = useState<"changes" | "files" | null>(null);
  /** The conversation on screen changed a file (`TerminalReaderView`'s probe):
   * until it did, the Diffs tab is greyed out. */
  const [changesKnown, setChangesKnown] = useState(false);
  // Diffs reads the conversation's files here, which a host tab's are not.
  const changesOn = panelPicked === "changes" && readerTopBar && changesOffered(readerAgent) && !readerOnHost;
  /** The conversation on screen names a file (`TerminalReaderView`'s list):
   * until it does, the Files tab is greyed out. */
  const [filesKnown, setFilesKnown] = useState(false);
  const filesOn = panelPicked === "files" && readerTopBar;
  const panelOn = changesOn || filesOn;
  const readerOn = readerAlways ? readerAvailable && !readerHidden : readerAvailable && (readerPreferred || panelOn);
  // The host's Terminal switch hands the keys to the CLI's screen.
  useEffect(() => {
    if (!readerAlways || !readerHidden) return;
    const timer = setTimeout(() => termRef.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, [readerAlways, readerHidden]);
  /** The chat in the side panel (`reader_side_chat`, the top bar's switch
   * beside the views): only the main window's own panes have its side panel;
   * an attach-only view (cockpit, root, Tabby) would pull the chat out from
   * under its own window. */
  const sideChatOffered = readerTopBar && !attachOnly && !isDetachedWindow();
  const sideChatOn = useSettingsStore((s) => s.settings?.reader_side_chat ?? false);
  /** On Terminal with the switch on, the chat stays read for the side panel,
   * beside the CLI's own screen. */
  const chatBesideTerminal = sideChatOffered && sideChatOn && !readerOn;
  const [readerNavigationSlot, setReaderNavigationSlot] = useState<HTMLSpanElement | null>(null);
  const [readerActionSlot, setReaderActionSlot] = useState<HTMLSpanElement | null>(null);
  const setReader = (on: boolean) => {
    setPanelPicked(null);
    useAgentReaderStore.getState().set(readerAgent, on);
    if (!on) setTimeout(() => termRef.current?.focus(), 0);
  };
  /** Leave Diffs, Files (or the terminal) for this pane's chat. */
  const showReaderChat = () => {
    setPanelPicked(null);
    if (!readerPreferred) useAgentReaderStore.getState().set(readerAgent, true);
  };

  // Keyboard steering switches this pane's view through `readerSteering`: the
  // view shown now, the views the strip offers (its enabled tabs), and the
  // switch itself. Registered only while the strip is drawn and the pane is
  // visible; the target reads the latest render through a ref.
  const readerViewNow: ReaderViewId = !readerOn ? "terminal" : changesOn ? "changes" : filesOn ? "files" : "chat";
  const readerViewsOffered: ReaderViewId[] = ["chat"];
  if (readerTopBar && (filesOn || filesKnown)) readerViewsOffered.push("files");
  if (changesOffered(readerAgent) && !readerOnHost && (changesOn || changesKnown)) readerViewsOffered.push("changes");
  if (readerTopBar) readerViewsOffered.push("terminal");
  /** Put the keys where `view` takes them: the chat's text box, a panel's own
   * root, else the terminal. */
  const focusReaderView = (view: ReaderViewId) => {
    const box = view === "chat" ? host?.querySelector<HTMLTextAreaElement>(".terminal-reader-composer textarea") : null;
    if (box) box.focus();
    else if (view === "changes" || view === "files") host?.querySelector<HTMLElement>(".terminal-changes")?.focus();
    else termRef.current?.focus();
  };
  const selectReaderView = (view: ReaderViewId) => {
    if (view === readerViewNow) return;
    if (view === "terminal") {
      setReader(false); // focuses the terminal itself
      return;
    }
    if (view === "chat") showReaderChat();
    else setPanelPicked(view);
    // The panel is not mounted until this render commits.
    setTimeout(() => focusReaderView(view), 0);
  };
  const readerSteerRef = useRef({ view: readerViewNow, offered: readerViewsOffered, select: selectReaderView });
  readerSteerRef.current = { view: readerViewNow, offered: readerViewsOffered, select: selectReaderView };
  const readerSteerOn = readerTopBar && visible;
  useEffect(() => {
    if (!readerSteerOn) return;
    return registerReaderViews(id, {
      view: () => readerSteerRef.current.view,
      offered: () => readerSteerRef.current.offered,
      show: (view) => readerSteerRef.current.select(view),
    });
  }, [id, readerSteerOn]);
  const readerOfferedKey = readerViewsOffered.join();
  useEffect(() => {
    if (!readerSteerOn) return;
    const facts = { view: readerViewNow, offered: readerSteerRef.current.offered };
    publishReaderViewFacts(id, facts);
    return () => publishReaderViewFacts(id, null, facts);
    // `readerOfferedKey` stands for the offered list (a new array every render).
  }, [id, readerSteerOn, readerViewNow, readerOfferedKey]);

  // Take keyboard focus only when this pane is the focused one (and opened);
  // over a shown Reader, its composer takes it.
  useEffect(() => {
    if (focused && !readerOn && openedRef.current && termRef.current) termRef.current.focus();
  }, [focused, readerOn]);

  const dismissSignIn = (url: string) => {
    dismissedSignIns.current.add(url);
    setSignIn(null);
  };

  // ── Server chips ───────────────────────────────────────────────────────────
  // The Ports list is read when a remote tab shows (a forward may have ended
  // with its host) and whenever the set of servers on screen changes.
  const remoteForPorts = locality.kind === "remote";
  useEffect(() => {
    if (visible && remoteForPorts) void usePortForwardStore.getState().refresh();
  }, [visible, remoteForPorts, servers]);
  const forwardOfServer = (server: ServerUrl) =>
    locality.kind !== "remote"
      ? null
      : (projectForwardRows(forwardRows).find(
          (r) =>
            r.projectId === locality.projectId &&
            r.hostId === locality.hostId &&
            r.remoteHost === server.host &&
            r.remotePort === server.port,
        ) ?? null);
  const serverForward = (server: ServerUrl) =>
    locality.kind === "remote"
      ? { projectId: locality.projectId, hostId: locality.hostId, remoteHost: server.host, remotePort: server.port, scheme: server.scheme, pathAndQuery: server.pathAndQuery }
      : null;
  const copyText = (text: string) => {
    invoke("copy_text_to_clipboard", { text })
      .then(() => useProjectsStore.setState({ switchToast: linkCopiedRef.current }))
      .catch(() => {});
  };
  const openServer = (server: ServerUrl) => {
    const forward = serverForward(server);
    if (forward) {
      void forwardServerRef.current(forward, true);
    } else if (locality.kind === "local") {
      // Asks like any link, loopback or not: the chip names host and port,
      // the dialog the exact address (path and token included).
      void openLinkRef.current(localPageUrl(server)).catch(() => {});
    } else {
      toast(t("terminal.remoteLoopback.unsupported"));
    }
  };
  const copyServer = (server: ServerUrl) => {
    const forward = serverForward(server);
    if (!forward) {
      if (locality.kind === "local") copyText(localPageUrl(server));
      else toast(t("terminal.remoteLoopback.unsupported"));
      return;
    }
    // A remote server's printed address is not reachable from here: forward it
    // (asking as Open does) and copy the forwarded one.
    void forwardServerRef.current(forward, false).then((localPort) => {
      if (localPort !== null) copyText(forwardedUrl(forward, localPort));
    });
  };

  const agentPane = paneKind === "agent" || paneKind === "local_agent";

  // One-time empty-AGENTS.md card: only agent panes of a real project probe,
  // only while visible (hidden panes catch up on show), at most once per
  // project, and never after the user dismissed it.
  useEffect(() => {
    if (!agentPane || !projectId || !visible) return;
    if (agentsEmptyProbed.current === projectId) return;
    if (agentsEmptyDismissed(projectId)) return;
    agentsEmptyProbed.current = projectId;
    let cancelled = false;
    invoke<boolean>("project_agents_empty", { projectId })
      .then((empty) => {
        if (!cancelled && empty) setAgentsEmpty(true);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [agentPane, projectId, visible]);

  // Paste the AGENTS.md fill instruction for the user to extend with their
  // own project description and submit themselves — never submitted for
  // them, so it cannot answer a trust dialog or a half-booted TUI.
  const fillAgentsEmpty = () => {
    termRef.current?.paste(`${buildScaffoldFillPrompt(["AGENTS.md"])}\n`);
    termRef.current?.focus();
    if (projectId) dismissAgentsEmpty(projectId);
    setAgentsEmpty(false);
  };

  // Files dragged in from the OS file manager (`lib/terminal/terminalDrop`):
  // an agent gets them through its folder's inbox as `@` references, a shell
  // their quoted paths — into the Reader's composer while it is up, else typed
  // into the terminal. Native listeners on the pane, so a drop onto the
  // composer (a portal into it) is caught too; a drag that carries no file path
  // (text dragged into the composer) keeps its default.
  const [dropActive, setDropActive] = useState(false);
  const readerOnRef = useRef(readerOn);
  readerOnRef.current = readerOn;
  const dropTRef = useRef(t);
  dropTRef.current = t;
  useEffect(() => {
    const pane = containerRef.current;
    if (!pane) return;
    const toast = (key: TranslationKey) => useProjectsStore.setState({ switchToast: dropTRef.current(key) });
    const onDragOver = (e: DragEvent) => {
      if (!e.dataTransfer || !isExternalFileDrag(e.dataTransfer)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
      setDropActive(true);
    };
    const onDragLeave = (e: DragEvent) => {
      if (!pane.contains(e.relatedTarget as Node | null)) setDropActive(false);
    };
    const onDrop = (e: DragEvent) => {
      setDropActive(false);
      if (!e.dataTransfer) return;
      const files = parseDroppedFiles(e.dataTransfer);
      if (files.length === 0) {
        if (Array.from(e.dataTransfer.types ?? []).includes("Files")) {
          e.preventDefault();
          toast("terminal.drop.noPath");
        }
        return;
      }
      e.preventDefault();
      void deliverDrop(id, files, agentPane).then(({ text, error }) => {
        if (text && !(readerOnRef.current && insertIntoReader(id, text))) {
          termRef.current?.paste(text);
          termRef.current?.focus();
        }
        if (error) toast(error);
      });
    };
    pane.addEventListener("dragover", onDragOver);
    pane.addEventListener("dragleave", onDragLeave);
    pane.addEventListener("drop", onDrop);
    return () => {
      pane.removeEventListener("dragover", onDragOver);
      pane.removeEventListener("dragleave", onDragLeave);
      pane.removeEventListener("drop", onDrop);
    };
  }, [id, agentPane]);
  const splitId = splitPtyId(id);
  return (
    <>
    <div
      ref={containerRef}
      className={dropActive ? "terminal-drop-active" : undefined}
      style={{
        flex: 1,
        minHeight: 0,
        minWidth: 0,
        position: "relative",
        display: "flex",
        flexDirection: "column",
        // Agent panes get a touch more breathing room on the left and a bit less
        // on the right (the viewport scrollbar already insets the right edge), so
        // the text margins read as balanced. FitAddon accounts for this padding.
        ...(zoomable ? { paddingLeft: 10, paddingRight: 4 } : null),
        // The ground under xterm's own canvas, which must be the SAME colour the
        // terminal paints — it shows through before the renderer's first frame
        // and in the strip below the last row. So it is read straight off
        // `terminalTheme` rather than restated as a second ternary over the same
        // schemes: that copy had already drifted (it answered #0d1117 for every
        // dark scheme, so a theme with its own background flashed the wrong one).
        background: terminalTheme(colorScheme).background,
      }}
    />
    {/* After the terminal, under it: the pane's first child stays its xterm
        host, and the strip keeps its place whether the chat is shown or not. */}
    {(paneKind === "agent" || paneKind === "local_agent") && splitId && (
      <TerminalPromptStrip
        ptyId={id}
        scope={splitId.scope}
        tabKey={splitId.key}
        background={terminalTheme(colorScheme).background}
        foreground={terminalTheme(colorScheme).foreground ?? "inherit"}
        // Over the chat the keys go back to its text box, not the terminal under it.
        onReturnFocus={() => focusReaderView(readerViewNow)}
        chatShown={readerOn}
        topBar={readerTopBar}
        navigationSlot={setReaderNavigationSlot}
        actionSlot={setReaderActionSlot}
        reader={readerAvailable && !readerAlways ? {
          open: readerOn,
          onToggle: () => setReader(!readerOn),
          changes: changesOffered(readerAgent) && !readerOnHost ? { open: changesOn, empty: !changesKnown, onToggle: () => {
            if (changesOn) showReaderChat();
            else setPanelPicked("changes");
          } } : undefined,
          files: readerTopBar ? { open: filesOn, empty: !filesKnown, onToggle: () => {
            if (filesOn) showReaderChat();
            else setPanelPicked("files");
          } } : undefined,
          cwd,
          onHost: readerOnHost ? readerAgent : undefined,
          sideChat: sideChatOffered,
        } : undefined}
      />
    )}
    {aiOff && (agentPane || assistant) && host && createPortal(
      <div className="terminal-drop-banner terminal-ai-off-banner" role="status">
        {t("terminal.aiOff.banner")} <UntestedTag id="sidePanel.aiSwitch" />
      </div>,
      host,
    )}
    {dropActive && host && createPortal(
      <div className="terminal-drop-banner">
        {t(agentPane ? "terminal.drop.hintAgent" : "terminal.drop.hintShell")} <UntestedTag id="terminal.drop.hint" />
      </div>,
      host,
    )}
    {(readerOn || readerTopBar) && splitId && host && (
      <TerminalReaderView
        host={host}
        ptyId={id}
        scope={splitId.scope}
        tabKey={splitId.key}
        cwd={cwd}
        localOnly={localOnly}
        visible={visible && (readerOn || chatBesideTerminal)}
        focused={focused && readerOn && !panelOn}
        paneFocused={focused}
        sideChatOffered={sideChatOffered}
        shown={readerOn}
        changesOpen={changesOn}
        filesOpen={filesOn}
        probeChanges={visible && readerTopBar && changesOffered(readerAgent) && !readerOnHost}
        onChangesKnown={setChangesKnown}
        onShowChat={showReaderChat}
        onShowFiles={readerTopBar ? () => setPanelPicked("files") : undefined}
        onShowChanges={readerTopBar && changesOffered(readerAgent) && !readerOnHost ? () => setPanelPicked("changes") : undefined}
        onFilesKnown={setFilesKnown}
        onOpenUrl={(url) => {
          void openLinkRef.current(url).catch(() => {});
        }}
        navigationSlot={readerNavigationSlot}
        actionSlot={readerActionSlot}
      />
    )}
    {signIn && host && (
      <TerminalSignInCard
        key={signIn.url}
        host={host}
        request={signIn}
        onOpen={() => {
          // A sign-in link on the tab's own loopback (a dev server's login) is
          // routed like any link: a remote tab's is forwarded, never this machine's port.
          if (routeLink(signIn.url, localityRef.current) !== "external") {
            void openLinkRef.current(signIn.url).catch(() => {});
          } else {
            // The card shows this exact address; its Open button is the ask.
            void openShownUrl(signIn.url).catch(() => {});
          }
        }}
        onCopy={() => {
          invoke("copy_text_to_clipboard", { text: signIn.url })
            .then(() => useProjectsStore.setState({ switchToast: signInCopiedRef.current }))
            .catch(() => {});
        }}
        onSendCode={(code) => {
          const term = termRef.current;
          if (!term) return;
          // Pasted, not typed: a bracketed paste reaches the prompt as one
          // piece. Enter follows once the program has taken it, as with the
          // initial input.
          term.paste(code);
          setTimeout(() => void writePtyInput(id, new Uint8Array([0x0d])).catch(console.error), 200);
          dismissSignIn(signIn.url);
          term.focus();
        }}
        onDismiss={() => dismissSignIn(signIn.url)}
      />
    )}
    {/* No server chips in an agent tab: an agent prints addresses in its prose,
        quoted code and tool output, so a `localhost:PORT` there is rarely a
        server the tab started, and its kind is a guess from nearby words. */}
    {host && visible && !signIn && !agentPane && (
      <TerminalServerChips
        host={host}
        servers={(locality.kind === "local" ? withoutOwnServers(servers, [phonePort]) : servers)
          .filter((server) => !dismissedServers.includes(server.url))}
        forwardedLocalPort={(server) => forwardOfServer(server)?.localPort ?? null}
        onOpen={openServer}
        onCopy={copyServer}
        onStop={(server) => {
          const row = forwardOfServer(server);
          if (row) void usePortForwardStore.getState().stop(row.id);
        }}
        onDismiss={(server) => setDismissedServers((prev) => [...prev, server.url])}
      />
    )}
    {signInDone && !signIn && host && (
      <TerminalSignInDoneCard
        host={host}
        pressEnter={signInDone.pressEnter}
        onContinue={() => {
          void writePtyInput(id, new Uint8Array([0x0d])).catch(console.error);
          setSignInDone(null);
        }}
        onDismiss={() => setSignInDone(null)}
      />
    )}
    {undoClearOffered && (!readerOn || readerCleared) && !signIn && !signInDone && host && (
      <TerminalUndoClearCard host={host} ptyId={id} />
    )}
    {paneKind === "local_agent" && !attachOnly && !undoClearOffered && !signIn && !signInDone && host && (
      <TerminalLocalAutoModeCard host={host} ptyId={id} />
    )}
    {agentPane && !attachOnly && !signIn && !signInDone && <TerminalLimitHandoff ptyId={id} visible={visible} cwd={cwd} />}
    {agentPane && !attachOnly && !signIn && !signInDone && host && (
      <TerminalDeadPaneCard host={host} ptyId={id} visible={visible} />
    )}
    {agentPane && !attachOnly && !signIn && !signInDone && host && <TerminalMcpStaleCard host={host} ptyId={id} />}
    {agentPane && !attachOnly && host && <TerminalSessionHostCard host={host} ptyId={id} visible={visible} />}
    {sandbox && projectId && !attachOnly && host && <TerminalContainerCard host={host} ptyId={id} visible={visible} />}
    {agentPane && projectId && agentsEmpty && !undoClearOffered && !signIn && !signInDone && host && (
      <TerminalAgentsEmptyCard
        host={host}
        projectId={projectId}
        onFill={fillAgentsEmpty}
        onDismiss={() => setAgentsEmpty(false)}
      />
    )}
    {/* The host's CLI only: a remote or container tab runs another install. */}
    {zoomable && !remoteHostId && !sandbox && !undoClearOffered && !agentsEmpty && !signIn && !signInDone && host && (
      <TerminalVersionCard host={host} cmd={cmd} />
    )}
    {keySelecting && host && createPortal(
      // The keyboard-steering legend's look, pinned inside the pane.
      <div className="steering-legend terminal-key-select" role="status">
        <span className="steering-legend-title">
          {t("terminal.keySelect.title")}
          <UntestedTag id="terminal.keySelect.title" />
        </span>
        <span className="steering-legend-item"><kbd>←↑↓→</kbd>{t("terminal.keySelect.move")}</span>
        <span className="steering-legend-item"><kbd>Shift</kbd><kbd>v</kbd>{t("terminal.keySelect.select")}</span>
        <span className="steering-legend-item"><kbd>V</kbd>{t("terminal.keySelect.lines")}</span>
        <span className="steering-legend-item"><kbd>Enter</kbd>{t("terminal.keySelect.copy")}</span>
        <span className="steering-legend-item"><kbd>Esc</kbd>{t("terminal.keySelect.leave")}</span>
      </div>,
      host,
    )}
    <PathLinkHint hover={visible ? pathHover : null} />
    {dialogs}
    </>
  );
}
