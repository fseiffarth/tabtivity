import type { MutableRefObject } from "react";
import { IS_HOST_WINDOWS } from "../../lib/platform";
import type { TabKind } from "../../stores/tabs";
import { agentDeliveryTurn, isDialogNavigationInput, isInterruptInput, lastPtyOutputAt, noteUserInput, splitPtyId, useActivityStore } from "../../stores/activity";
import { noteAgentSubmit } from "../../stores/agents/agentModels";
import { noteTypedClear } from "../../stores/agents/agentClearUndo";
import { notePromptTrailInput } from "../../stores/agents/promptTrail";
import { bumpUsage, markAgentActive } from "../../stores/usage";
import { isDetachedWindow } from "../../stores/detachedContext";
import { METRIC, agentPromptLeaf, sub } from "../../lib/usageMetrics";
import { ROOT_SCOPE } from "../../lib/terminal/ptyId";
import { bufferTail, isCodexCommand, isTerminalAutoReply } from "../../lib/terminal/terminalControl";
import { writePtyInput } from "../../lib/terminal/terminalInput";
import { agentLabelOfCmd, dialogOnScreen } from "../../lib/agents/dialogOnScreen";
import { noteDraftInput, noteInput } from "../../lib/agents/promptCount";
import { noteInputFrom } from "../../lib/agents/inputFrom";
import { agentEnterKey } from "../../../shared/agentComposer";
import { registerScheduledAgentInput } from "../../lib/agents/scheduledAgentInput";
import { watchTypedLanding } from "../../lib/agents/typedLanded";
import { wakePhoneHolds } from "../../lib/agents/phoneHolds";
import { noteTypedLine, screenAtCursor } from "../../lib/agents/typedClear";
import { isSessionCommand } from "../../lib/agents/prompt/chart";
import { isOpenCodeTab, openCodeDialogCloseKeys } from "../../../mobile-web/src/terminal/openCodeMini";
import { bufferRows } from "../../../mobile-web/src/terminal/subagentInput";
import { PTY_ENCODER } from "./terminalViewInput";
import type { TerminalLife } from "./terminalViewLife";

/** How long a tab must have been quiet before a scheduled prompt may be typed
 *  into it. Shared by the local arming and the digest-backed fallback below so
 *  a hidden pane is held to the same cushion as a visible one. */
const SCHEDULED_SETTLE_MS = 1200;
/** Longest an agent tab holds the user's keystrokes back waiting to type its
 *  launch line (boot wait is capped at 5 s after ready; this covers a slow
 *  spawn too). Past it the hold lifts and what was held is dropped. */
const HOLD_INPUT_MAX_MS = 15000;

/** Counts what is asked in a pane, for the usage recap. */
export function createSubmitCounter({ id, kind, cmd, env }: {
  id: string;
  kind: TabKind;
  cmd: string;
  env: Record<string, string>;
}) {
  const agentLeaf = agentPromptLeaf({ kind, cmd, env });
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
  return countSubmit;
}

/** Scheduler input is registered by the PTY-owning main-window view, and by
 *  a popout's view in the popout's own heap — that heap's registry serves
 *  only its Chat composer (the schedule hosts run in the main window), so
 *  it never becomes a second delivery owner. An attach-only mirror in the
 *  main window (root console, overlay column) registers nothing. Readiness
 *  waits for terminal-ready plus real TUI output and a short settle
 *  cushion, matching the initial-input gate below. A woken sleeping pane
 *  keeps the settledness its parked stand-in carried. */
export function createScheduledInput(life: TerminalLife, { id, cmd, inputTargetId, attachOnly, sandbox, settled, onRemoteHost, countSubmit, openedRef, visibleRef, scheduledReady, terminalReadySeen, firstOutputAt, scheduledSettleTimer }: {
  id: string;
  cmd: string;
  /** The id the input is registered under; none for a pane nothing prompts. */
  inputTargetId: string | undefined;
  attachOnly: boolean;
  sandbox: boolean;
  /** The pane woke with its program already settled. */
  settled: boolean;
  onRemoteHost: () => boolean;
  countSubmit: () => void;
  openedRef: MutableRefObject<boolean>;
  visibleRef: MutableRefObject<boolean>;
  scheduledReady: MutableRefObject<boolean>;
  terminalReadySeen: MutableRefObject<boolean>;
  firstOutputAt: MutableRefObject<number | null>;
  scheduledSettleTimer: MutableRefObject<ReturnType<typeof setTimeout> | null>;
}) {
  const takesPrompts = !attachOnly || isDetachedWindow();
  const enterKey = agentEnterKey(cmd, IS_HOST_WINDOWS && !sandbox && !onRemoteHost());
  const codexConsole = IS_HOST_WINDOWS && !sandbox && isCodexCommand(cmd) && !onRemoteHost();
  let settledOnce = settled;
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
      if (life.cancelled()) return;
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
  const unregisterScheduled = inputTargetId && takesPrompts
    ? registerScheduledAgentInput(inputTargetId, {
        ptyId: id,
        ready: scheduledInputReady,
        started: scheduledInputStarted,
        // A pane never shown has no terminal — and parsed no output, so no
        // mode either: the answer for it is what it always was.
        bracketedPaste: () => life.term()?.modes.bracketedPasteMode === true,
        // The family decides whether the markers are used at all: a prompt
        // pasted into Claude Code arrives as `<pasted_content>` rather than
        // as the question (`bracketsAgentMessage`).
        agent: cmd,
        enterKey,
        codexConsole,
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
        dialogCloseKeys: () => {
          const term = life.term();
          return term && isOpenCodeTab(cmd) ? openCodeDialogCloseKeys(bufferRows(term.buffer.active, term.rows)) : [];
        },
        // Read before a prompt goes in (a dialog would take its words) and
        // after (whether it went, `submitLanding`); only while shown, since a
        // hidden pane's xterm is not fed.
        liveScreen: () => {
          const term = life.term();
          return term && openedRef.current && visibleRef.current
            ? { buffer: term.buffer.active, rows: term.rows, cols: term.cols, agentLabel: agentLabelOfCmd(cmd) }
            : null;
        },
        // A local Windows pane's ConPTY feeds a paste to the CLI a key
        // event at a time; Codex's submit keys wait until it shows, or it
        // pastes them into the words and sends nothing. Codex only: its
        // box is the one whose drawing `typedLanded` reads. The screen is
        // readable only while this pane parses its output.
        ...(codexConsole
          ? {
              watchTyped: (message: string) =>
                watchTypedLanding(
                  () => {
                    const term = life.term();
                    return term && openedRef.current && visibleRef.current ? bufferTail(term.buffer.active, term.rows) : null;
                  },
                  message,
                ),
            }
          : {}),
      })
    : undefined;

  /** Teardown: no longer the pane's prompt input. */
  const stopScheduled = () => {
    if (scheduledSettleTimer.current) clearTimeout(scheduledSettleTimer.current);
    unregisterScheduled?.();
  };
  /** What a pane going to sleep parks for its next owner, with a stand-in for
   *  the registration above. */
  const parkScheduled = () => {
    const bracketed = life.term()?.modes.bracketedPasteMode === true;
    const ready = terminalReadySeen.current;
    const quiet = () => {
      const last = lastPtyOutputAt(id);
      return last !== undefined && Date.now() - last >= SCHEDULED_SETTLE_MS;
    };
    return {
      ready,
      settled: settledOnce,
      release: inputTargetId
        ? registerScheduledAgentInput(inputTargetId, {
            ptyId: id,
            ready: () => ready && quiet(),
            started: () => settledOnce || (agentDeliveryTurn(id)?.startedAt ?? 0) >= lifecycleAt || (ready && quiet()),
            bracketedPaste: () => bracketed,
            agent: cmd,
            enterKey,
            codexConsole,
            recordAuthorizedInput: () => {
              noteUserInput(id);
              countSubmit();
            },
            noteInput: () => noteUserInput(id),
          })
        : null,
    };
  };
  return { armScheduledReady, stopScheduled, parkScheduled };
}

/** The user's keystrokes on their way to the PTY, and their hold while a
 *  launch line is still to be typed (`holding`). */
export function createKeyboardInput(life: TerminalLife, { id, kind, cmd, countSubmit, holding }: {
  id: string;
  kind: TabKind;
  cmd: string;
  countSubmit: () => void;
  holding: boolean;
}) {
  const screenNow = () => {
    const term = life.term();
    return term ? screenAtCursor(term.buffer.active) : null;
  };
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
      if ((kind === "agent" || kind === "local_agent") && noteTypedLine(id, data, screenNow)) {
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

  // An agent tab's auto-typed line (a flow's opening prompt or slash
  // command) is typed a second or more after launch, once the TUI has booted.
  // Anything the user typed in that window landed in the same input box and
  // the two ran together. So the user's keystrokes are held until that line
  // has been submitted and then replayed in order; the program's own terminal
  // replies (DA, cursor position, focus) still pass straight through, since
  // its boot waits on them. A launch that types nothing after all (trust
  // dialog, already claimed) DROPS what was held: flushed into Claude's trust
  // dialog, an Enter would answer `No, exit`. `HOLD_INPUT_MAX_MS` bounds the
  // hold for a spawn that never reports ready, so the pane can never lock the
  // keyboard for good.
  let holdingInput = holding;
  const heldInput: string[] = [];
  let holdInputTimer: ReturnType<typeof setTimeout> | null = null;
  const releaseHeldInput = (flush: boolean) => {
    if (!holdingInput) return;
    holdingInput = false;
    if (holdInputTimer) clearTimeout(holdInputTimer);
    const held = heldInput.splice(0);
    if (flush && !life.cancelled()) for (const data of held) forwardInput(data);
  };
  if (holdingInput) holdInputTimer = setTimeout(() => releaseHeldInput(false), HOLD_INPUT_MAX_MS);
  /** Teardown: drop the hold's own deadline. */
  const stopHold = () => {
    if (holdInputTimer) clearTimeout(holdInputTimer);
  };
  return {
    forwardInput,
    releaseHeldInput,
    stopHold,
    holdingNow: () => holdingInput,
    /** Keep a keystroke back until the hold is released. */
    holdInput: (data: string) => void heldInput.push(data),
  };
}
