import { agentInputWrites, agentQueueWrites, bracketsAgentMessage } from "../../../shared/agentComposer";
import { CODEX_CONSOLE_SUBMIT, codexConsoleWrites } from "../../../shared/codexConsole";
import { leavePtyCopyMode, writeAppInput, writePtyInput } from "../terminal/terminalInput";
import { screenInput, type LiveScreen } from "./submitLanding";

const ENCODER = new TextEncoder();
const WRITE_GAP_MS = 24;
/**
 * The wait before a submission's last write, its Enter — the phone's
 * (`useComposer.ts`) and `paneKeys.ts`' pacing. A prompt typed in more than one
 * piece keeps Claude Code redrawing, and at the write gap its Enter arrived in
 * the same read as the last piece: the words stayed in the composer and the
 * chat's bubble said "Sending…" for good (2.1.317, 3 of 8 two-piece prompts
 * probed 2026-11-03; none of the one-piece ones).
 */
const SUBMIT_GAP_MS = 200;
/**
 * How long a prefix command is given before the next submission goes in, when
 * the caller supplies no settle of its own. A slash command owns a whole turn:
 * `/clear` empties the conversation, `/model` swaps the model, and typing the
 * prompt into a composer that is still redrawing loses it. `AgentScheduleHost`
 * passes a real output-settle waiter; this is only the floor for a caller
 * without one (and for tests).
 */
const PREFACE_GAP_MS = 400;

export interface ScheduledAgentInput {
  ptyId: string;
  ready: () => boolean;
  /** The pane is up and taking keystrokes, busy or not (`ready` also wants the
   *  agent quiet). Unset reads as `ready`. */
  started?: () => boolean;
  bracketedPaste: () => boolean;
  /** What launches the agent, for {@link bracketsAgentMessage}: the markers are
   *  per family, and Claude Code reads a pasted prompt as quoted content rather
   *  than as the question asked. Unset takes the pane's answer as it stands. */
  agent?: string;
  /** Stamps input AND counts one asked prompt — the message, never a prefix. */
  recordAuthorizedInput: () => void;
  /** Stamps input only. Used for prefix commands, which are not prompts: the
   *  usage recap counts what the user asked, and `/clear` is not a question. */
  noteInput?: () => void;
  /** Keys that close a dialog the CLI has up over its composer, typed before
   *  anything goes in — OpenCode's (`openCodeDialogCloseKeys`), which would
   *  otherwise take the words instead of the agent. Unset or empty: none. */
  dialogCloseKeys?: () => string[];
  /** Set where typed words reach the CLI slowly — a local Windows pane, whose
   *  ConPTY hands them over one key event each (`typedLanded.ts`). Called
   *  before the message is typed; the wait it returns resolves once the
   *  message shows in the CLI's box, and only then go the submit keys, which
   *  would otherwise land inside the paste. Unset: no wait. */
  watchTyped?: (message: string) => () => Promise<void>;
  /** The Enter that submits here (`agentEnterKey`). Unset: a carriage return. */
  enterKey?: string;
  /** A Codex straight on this Windows machine's console: its words and submit
   *  keys go in as `codexConsoleWrites`. */
  codexConsole?: boolean;
  /** The pane's live screen while it is shown and fed (a hidden pane's is
   *  stale): read for a dialog before words go in, and after them for whether
   *  they went (`submitLanding`). Unset or null: not read. */
  liveScreen?: () => LiveScreen | null;
}

export interface SubmitOptions {
  /** Editor keys that replace an existing draft before the first submission. */
  draftReset?: string;
  /** Called at the message, after any prefix commands have settled. */
  beforeMessage?: () => void;
  /** Slash commands submitted one at a time, in order, before the message. */
  preface?: string[];
  /** Awaited between submissions instead of the fixed {@link PREFACE_GAP_MS}. */
  settle?: (ptyId: string) => Promise<void>;
  /** Go in while the agent works, as a prompt typed then would (the CLI queues
   *  it): only a pane that is not up yet refuses. */
  whileBusy?: boolean;
}

const inputs = new Map<string, ScheduledAgentInput>();

/** Targets whose CLI has a session picker (`/model`, `/permissions`) up over its
 * composer, counted: the Reader's facts row, steering's prompt box and the
 * markup model chip may each hold one for the same tab. */
const pickersOpen = new Map<string, number>();

/** Mark `scheduleTargetId`'s picker as up until the returned release is
 * called. While it is, the CLI's keyboard belongs to the picker: a prompt
 * typed then lands in the picker — a digit in it can even pick a model — and
 * is never seen by the agent, so the target takes no message (`ready` and
 * `started` read false, and a scheduled delivery waits rather than being
 * claimed and lost). */
export function holdSessionPicker(scheduleTargetId: string): () => void {
  pickersOpen.set(scheduleTargetId, (pickersOpen.get(scheduleTargetId) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (pickersOpen.get(scheduleTargetId) ?? 1) - 1;
    if (left > 0) pickersOpen.set(scheduleTargetId, left);
    else pickersOpen.delete(scheduleTargetId);
  };
}

/** Whether a session picker is up in `scheduleTargetId`'s CLI ({@link holdSessionPicker}). */
export function sessionPickerOpen(scheduleTargetId: string): boolean {
  return pickersOpen.has(scheduleTargetId);
}

/** A message was refused because a session picker is up in the CLI. */
export class SessionPickerOpenError extends Error {
  constructor() {
    super("a model or mode list is open in the agent: choose from it or close it first");
    this.name = "SessionPickerOpenError";
  }
}

/** Whether `input`'s live screen shows a dialog or a screen of the CLI's own
 * (`screenInput`), which would take typed words as its keys: a question's
 * row picked, a settings form toggled and closed — and the agent never sees
 * them. False when the screen is not read. */
function screenBlocked(input: ScheduledAgentInput): boolean {
  const screen = input.liveScreen?.();
  return !!screen && screenInput(screen) === "blocked";
}

/** Whether `scheduleTargetId`'s pane has a dialog up that typed words would
 * answer ({@link screenBlocked}). */
export function agentDialogOpen(scheduleTargetId: string): boolean {
  const input = inputs.get(scheduleTargetId);
  return !!input && screenBlocked(input);
}

/** A message was refused because a dialog is up in the CLI. */
export class AgentDialogOpenError extends Error {
  constructor() {
    super("a dialog is open in the agent: answer or close it first");
    this.name = "AgentDialogOpenError";
  }
}

export function registerScheduledAgentInput(
  scheduleTargetId: string,
  registered: ScheduledAgentInput,
): () => void {
  // Readiness is the one gate every sender and scheduler asks first: a
  // scheduled delivery waits out a picker or a dialog rather than typing into it.
  const open = () => sessionPickerOpen(scheduleTargetId) || screenBlocked(registered);
  const input: ScheduledAgentInput = {
    ...registered,
    ready: () => registered.ready() && !open(),
    ...(registered.started ? { started: () => registered.started!() && !open() } : {}),
  };
  inputs.set(scheduleTargetId, input);
  return () => {
    if (inputs.get(scheduleTargetId) === input) inputs.delete(scheduleTargetId);
  };
}

export function scheduledAgentInput(scheduleTargetId: string): ScheduledAgentInput | undefined {
  return inputs.get(scheduleTargetId);
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** How many of `writes` are submit keys at its end: the Enter, and the key
 *  before it that queues the prompt (`agentQueueWrites`: Codex's Tab,
 *  OpenCode's Ctrl+X). A message's own text never holds either
 *  (`sanitizeAgentMessage`). */
function submitKeyCount(writes: readonly string[]): number {
  const before = writes.length >= 2 ? writes[writes.length - 2] : undefined;
  return before === "\t" || before === "\x18" ? 2 : 1;
}

/** Each write of `writes` in turn, the last (the Enter, as the pane's
 *  `enterKey`) {@link SUBMIT_GAP_MS} after the rest, once the pane is out of
 *  tmux's copy mode. `landed`, when given, is awaited before the submit keys. */
async function typeWrites({ ptyId, enterKey, codexConsole }: ScheduledAgentInput, writes: readonly string[], landed?: () => Promise<void>): Promise<void> {
  await leavePtyCopyMode(ptyId);
  const keys = codexConsole ? codexConsoleWrites(writes) : [...writes.slice(0, -1), enterKey ?? writes[writes.length - 1]];
  const firstKey = writes.length - submitKeyCount(writes);
  for (let index = 0; index < writes.length; index += 1) {
    if (index === firstKey && landed) await landed();
    await writePtyInput(ptyId, ENCODER.encode(keys[index]));
    if (index + 1 < writes.length) await wait(index + 2 === writes.length ? SUBMIT_GAP_MS : WRITE_GAP_MS);
  }
}

/**
 * Safe composer replacement used after the occurrence has been claimed.
 *
 * The prefix commands are SEPARATE submissions, in order, then the message —
 * never extra lines of one message, because a CLI's `/clear` or `/model` takes
 * the whole line and would swallow the prompt appended to it. A prefix that
 * sanitized away upstream is skipped rather than submitted as a bare newline.
 */
export async function submitScheduledAgentMessage(
  scheduleTargetId: string,
  message: string,
  options: SubmitOptions = {},
): Promise<string> {
  const input = inputs.get(scheduleTargetId);
  if (input && sessionPickerOpen(scheduleTargetId)) throw new SessionPickerOpenError();
  if (input && screenBlocked(input)) throw new AgentDialogOpenError();
  const takesInput = options.whileBusy ? (input?.started ?? input?.ready) : input?.ready;
  if (!input || !takesInput?.()) throw new Error("agent terminal is not ready");
  const bracketed = bracketsAgentMessage(input.agent, input.bracketedPaste());
  const typed = agentInputWrites(message, bracketed, input.agent);
  if (typed.length === 0) throw new Error("scheduled prompt is empty");
  const messageWrites = options.whileBusy ? agentQueueWrites(typed, input.agent, message) : typed;
  const prefaceWrites = (options.preface ?? [])
    .map((command) => agentInputWrites(command, bracketed, input.agent))
    .filter((writes) => writes.length > 0);

  const submissions = [...prefaceWrites, messageWrites];
  if (options.draftReset) submissions[0][0] = options.draftReset;
  submissions[0] = [...(input.dialogCloseKeys?.() ?? []), ...submissions[0]];
  for (let submission = 0; submission < submissions.length; submission += 1) {
    // Only the message counts as a prompt asked; a prefix command still stamps
    // input, or the output it provokes would not read as this tab working.
    const isMessage = submission === submissions.length - 1;
    if (isMessage) { options.beforeMessage?.(); input.recordAuthorizedInput(); }
    else input.noteInput?.();
    // A prefix is a short slash command; the message is what can be long.
    const landed = isMessage ? input.watchTyped?.(message) : undefined;
    await typeWrites(input, submissions[submission], landed);
    if (submission + 1 < submissions.length) {
      await (options.settle ? options.settle(input.ptyId) : wait(PREFACE_GAP_MS));
    }
  }
  return input.ptyId;
}

/**
 * One session command (`/resume <id>`, …) submitted on its own, the way a
 * prefix command goes in: it stamps input so its output reads as the tab
 * working, but is not counted as a prompt asked.
 */
export async function submitScheduledAgentCommand(scheduleTargetId: string, command: string): Promise<string> {
  const input = inputs.get(scheduleTargetId);
  if (!input || !input.ready()) throw new Error("agent terminal is not ready");
  const typed = agentInputWrites(command, bracketsAgentMessage(input.agent, input.bracketedPaste()), input.agent);
  if (typed.length === 0) throw new Error("command is empty");
  const writes = [...(input.dialogCloseKeys?.() ?? []), ...typed];
  input.noteInput?.();
  await typeWrites(input, writes);
  return input.ptyId;
}

/** Enter alone, for a submit the CLI dropped (`AgentScheduleHost`'s
 *  `confirmFreshSubmit`). False when the tab's input is gone. */
export async function pressScheduledAgentSubmit(scheduleTargetId: string): Promise<boolean> {
  const input = inputs.get(scheduleTargetId);
  if (!input) return false;
  await writeAppInput(input.ptyId, ENCODER.encode(input.codexConsole ? CODEX_CONSOLE_SUBMIT : input.enterKey ?? "\r"));
  return true;
}

export function _clearScheduledAgentInputsForTest(): void {
  inputs.clear();
  pickersOpen.clear();
}
