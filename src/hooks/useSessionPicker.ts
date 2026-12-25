import { agentFamily } from "../../shared/agentComposer";
import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { OpenCodePickerWalk, isOpenCodeTab, openCodeDialogCloseKeys, openCodeModelKeys, openCodeVariantKeys } from "../../mobile-web/src/terminal/openCodeMini";
import { antigravityEffortKeys, isAntigravityTab, type AntigravityEffort } from "../../mobile-web/src/terminal/antigravity";
import { sameSelectStep, selectMoveKeys, type SelectPrompt, type SelectStep } from "../../mobile-web/src/terminal/selectPrompt";
import { closePicker } from "../../mobile-web/src/terminal/pickerClose";
import { bufferRows } from "../../mobile-web/src/terminal/subagentInput";
import { catalogEffortStep, liveModelPick, modelRowsOf, modelRowsStep, sameModelRows, type ModelCatalog, type ModelRow, type ModelRows } from "../../mobile-web/src/terminal/modelRows";
import { COPILOT_WALK, type CopilotPickerPage } from "../../mobile-web/src/terminal/copilotPicker";
import { isCopilotTab } from "../../mobile-web/src/terminal/copilotStatus";
import { modelPickKeys, readAntigravitySlider, readCopilotModelPage, readModelPicker, readOpenCodeModelPage } from "../lib/agents/readerLive";
import { useT } from "../lib/i18n";
import { holdSessionPicker, submitScheduledAgentCommand } from "../lib/agents/scheduledAgentInput";
import { terminalFor } from "../lib/terminal/terminalRegistry";
import { effectiveTabLocation, type TabEntry } from "../stores/tabs";
import { useProjectsStore } from "../stores/projects";
import { isHostPinned } from "../lib/projectTabHost";
import { splitPtyId } from "../lib/terminal/ptyId";

/** How often the picker is read while it is open, how long a picker that is
 * never drawn (or an answer that never lands) is waited for, and how long an
 * answered step is given to draw the next one (Codex's reasoning level). */
const PICKER_POLL_MS = 150;
const PICKER_WAIT_MS = 6_000;
const NEXT_STEP_WAIT_MS = 700;
/** How long a model list stays unchanged before it is kept for the next
 * opening: a frame split across reads is not the list. */
const KEEP_SETTLE_MS = 500;
const CODEX_MODEL_TITLE = "Select Model and Effort";
const CODEX_LEVEL_TITLE = "Select Reasoning Level for ";

export { CLAUDE_EFFORTS } from "../../shared/claudeEfforts";

export type SessionPickerCommand = "/model" | "/permissions";

/** Whether `tab`'s model can be picked from its own `/model` list. Not on a
 * local-model tab: its model is the Ollama one it was launched on, and the
 * driver's list (OpenCode's providers, Claude's or Codex's cloud models) would
 * only offer to move the tab off it. */
export function modelPickOffered(tab: Pick<TabEntry, "kind" | "cmd">): boolean {
  return tab.kind !== "local_agent" && ["claude", "codex", "gemini", "qwen", "opencode", "antigravity", "copilot"].includes(agentFamily(tab.cmd));
}

/** The effort slider as a list of its own, one row per stop. */
function sliderPrompt(slider: AntigravityEffort, title: string): SelectPrompt {
  return {
    options: slider.stops.map((stop, index) => ({ index, number: index + 1, label: stop.label, ...(stop.description ? { description: stop.description } : {}) })),
    current: slider.current,
    title,
    start: 0,
    question: 0,
    context: 0,
  };
}

function sameSlider(a: AntigravityEffort | null, b: AntigravityEffort | null): boolean {
  if (!a || !b) return a === b;
  return a.current === b.current && a.stops.length === b.stops.length
    && a.stops.every((stop, at) => stop.label === b.stops[at].label && stop.description === b.stops[at].description);
}

export interface SessionPicker {
  /** The command's picker was asked for and has not gone yet. */
  picking: boolean;
  command: SessionPickerCommand;
  /** The picker as the pane draws it right now. */
  picker: SelectPrompt | null;
  /** The step to answer — null while an answered one waits for its redraw. */
  step: SelectPrompt | null;
  /** The step to list: the one on screen, the answered one still up, or
   * until the picker is drawn the rows this CLI build's picker drew last
   * time (`remembered_model_rows`). */
  shownStep: SelectStep | null;
  /** `shownStep` is the remembered rows: a tap on one waits for the live
   * picker and is answered there by its label. */
  remembered: boolean;
  /** The remembered rows are the list the CLI printed on its own
   * (`services::model_catalog`), not rows its picker drew. */
  fromCatalog: boolean;
  /** No answer can go in right now. */
  busy: boolean;
  /** OpenCode's list is still being scrolled through and put together. */
  listing: boolean;
  /** `model`: the session's model as its status line prints it, for
   * Codex's effort list to be listed at once from its kept levels. */
  open: (command?: SessionPickerCommand, options?: { effortOnly?: boolean; model?: string }) => void;
  choose: (index: number) => void;
  /** Close it here and, when it is up, in the session (its own Escape). */
  close: () => void;
}

/**
 * A session's own picker — `/model` (its effort the next step, outside
 * Claude), Codex's `/permissions` — opened in the pane and listed off its live
 * screen (`readModelPicker`), an option answered with the keys the session
 * takes (`modelPickKeys`). The Reader's facts row and steering's prompt box
 * both list it. Codex's effort chip advances past the current model so the
 * first choice is the reasoning level.
 *
 * A local tab's `/model` sheet lists the rows its CLI build's picker drew last
 * time at once (`services::model_rows`), else the list the CLI printed on its
 * own (`services::model_catalog`: OpenCode, Codex — Codex's effort list too),
 * and remembers the live ones once they are drawn; a remembered row tapped
 * before then is held and answered in the live picker by its label, or
 * dropped when the live picker lacks it.
 */
export function useSessionPicker({ tab, ptyId, agentLabel, typeKeys }: {
  tab: TabEntry;
  ptyId: string;
  agentLabel: string;
  typeKeys: (keys: string[], canWrite?: (key: string) => boolean) => Promise<void>;
}): SessionPicker {
  const [picking, setPicking] = useState(false);
  const [command, setCommand] = useState<SessionPickerCommand>("/model");
  const [picker, setPicker] = useState<SelectPrompt | null>(null);
  const [answered, setAnswered] = useState<SelectStep | null>(null);
  const [effortOnly, setEffortOnly] = useState(false);
  const t = useT();
  /** Antigravity keeps the model and its effort on one dialog and draws the
   * slider only under the highlighted row. A model tap walks the highlight
   * there (`effortFor`, by the row's printed number) and nothing is accepted
   * until the slider the dialog then draws for it has been read and answered. */
  const antigravity = isAntigravityTab(agentLabel);
  /** Copilot's picker numbers nothing and scrolls: its walk lists it
   * (`copilotWalk`), and a tap walks the highlight to the row and presses
   * Enter once the screen shows it there — Antigravity's way, with no slider. */
  const copilot = !isOpenCodeTab(agentLabel) && isCopilotTab(agentLabel);
  const [slider, setSlider] = useState<AntigravityEffort | null>(null);
  const [effortFor, setEffortFor] = useState<{ number: number; label: string } | null>(null);
  const sawPicker = useRef(false);
  /** The rows remembered for this CLI build, while the picker is not drawn;
   * the one tapped among them; whether this opening has answered or kept a
   * live list yet (only an opening's first list is the model list — Codex's
   * next step is its reasoning levels). */
  const [rememberedStep, setRememberedStep] = useState<SelectStep | null>(null);
  const [heldPick, setHeldPick] = useState<Pick<ModelRow, "label" | "description"> | null>(null);
  /** Codex's reasoning levels were drawn in this opening: the kept ones are
   * not listed again while the answered step closes. */
  const [levelsDrawn, setLevelsDrawn] = useState(false);
  /** The rows listed before the picker is drawn are the CLI's own printed
   * list (`model_catalog`), not rows a picker drew. */
  const [previewFromCatalog, setPreviewFromCatalog] = useState(false);
  const answeredOnce = useRef(false);
  const opening = useRef(0);
  /** …and its closings: one still waiting for the session's picker to go ends
   * when the next is opened. */
  const closing = useRef(0);
  const rowsKept = useRef(false);
  // The remembered rows are this machine's CLI build's: only for a tab that
  // runs here. A VM or remote-only project's tab never does, whatever it stored.
  const scope = splitPtyId(ptyId)?.scope;
  const hostPinned = useProjectsStore((s) => isHostPinned(s.projects.find((p) => p.id === scope)));
  const runsHere = effectiveTabLocation(tab, { hostPinned }) === "local";
  // Rows are kept and listed per scope (gap 95): a tab's screen fills only its own scope's sheets.
  // OpenCode's effort list is no model list.
  const rememberRows = command === "/model" && !(effortOnly && isOpenCodeTab(agentLabel)) && !!tab.cmd && !!scope && runsHere;
  const typeKeysNow = useRef(typeKeys);
  useEffect(() => { typeKeysNow.current = typeKeys; });
  /** OpenCode's list is a scroll box that shows a slice of itself: the walk
   * scrolls it and lists the slices put together (`OpenCodePickerWalk`). */
  const walk = useRef<OpenCodePickerWalk | null>(null);
  if (!walk.current) walk.current = new OpenCodePickerWalk((keys, live) => { void typeKeysNow.current(keys, live).catch(() => {}); });
  /** …and so is Copilot's, which draws no row numbers. */
  const copilotWalk = useRef<OpenCodePickerWalk<CopilotPickerPage> | null>(null);
  if (!copilotWalk.current) {
    copilotWalk.current = new OpenCodePickerWalk((keys, live) => { void typeKeysNow.current(keys, live).catch(() => {}); }, undefined, COPILOT_WALK);
  }
  useEffect(() => () => {
    opening.current += 1;
    walk.current?.reset();
    copilotWalk.current?.reset();
  }, []);

  // While the picker is up it owns the CLI's keyboard: no prompt may be typed
  // into the session (it would land in the picker and be lost).
  const scheduleTargetId = tab.scheduleTargetId;
  useEffect(() => {
    if (!picking || !scheduleTargetId) return;
    return holdSessionPicker(scheduleTargetId);
  }, [picking, scheduleTargetId]);

  useEffect(() => {
    if (!picking) return;
    const openCode = isOpenCodeTab(agentLabel);
    const read = () => {
      const term = terminalFor(ptyId);
      let next: SelectPrompt | null;
      if (openCode) {
        walk.current?.read(term ? readOpenCodeModelPage(term.buffer.active) : null);
        next = walk.current?.prompt() ?? null;
      } else if (copilot) {
        copilotWalk.current?.read(term ? readCopilotModelPage(term.buffer.active) : null);
        next = copilotWalk.current?.prompt() ?? null;
      } else {
        next = term ? readModelPicker(term.buffer.active, agentLabel) : null;
        if (antigravity) {
          const drawn = term && next ? readAntigravitySlider(term.buffer.active) : null;
          setSlider((previous) => (sameSlider(previous, drawn) ? previous : drawn));
        }
      }
      setPicker((previous) => (previous && next && sameSelectStep(previous, next)
        && previous.current === next.current
        && previous.options[previous.current]?.description === next.options[next.current]?.description
        && previous.options.length === next.options.length
        && previous.options.every((option, at) => option.unavailable === next?.options[at].unavailable)
        && previous.hidden === next.hidden ? previous : next));
    };
    read();
    const timer = setInterval(read, PICKER_POLL_MS);
    return () => {
      clearInterval(timer);
      walk.current?.reset();
      copilotWalk.current?.reset();
    };
  }, [picking, ptyId, agentLabel, antigravity, copilot]);

  const finish = useCallback(() => {
    opening.current += 1;
    setPicking(false);
    setPicker(null);
    setAnswered(null);
    setSlider(null);
    setEffortFor(null);
    setRememberedStep(null);
    setHeldPick(null);
    setLevelsDrawn(false);
    setPreviewFromCatalog(false);
  }, []);
  /** OpenCode's picker is opened by keys, not a command: one this never read
   * is still up in the session, where the next prompt would land in it
   * (`openCodeDialogCloseKeys`). Closed there; nothing is sent without one. */
  const closeUnread = useCallback(() => {
    const term = terminalFor(ptyId);
    if (!term || !isOpenCodeTab(agentLabel)) return;
    const keys = openCodeDialogCloseKeys(bufferRows(term.buffer.active, term.rows));
    if (keys.length > 0) void typeKeysNow.current(keys).catch(() => {});
  }, [ptyId, agentLabel]);

  // The step on screen, unless it is the one just answered and the session
  // has not redrawn yet.
  const modelStep = picker && answered && sameSelectStep(answered, picker) ? null : picker;
  /** Whether the highlight has reached the model a tap chose, so the slider on
   * screen is that model's. */
  const landed = !!effortFor && !!picker && picker.options[picker.current]?.number === effortFor.number;
  const effortStep = effortFor && landed && slider && slider.stops.length > 1
    ? sliderPrompt(slider, t("mobile.model.effortTitle", { model: effortFor.label }))
    : null;
  const step = effortFor ? effortStep : modelStep;
  const currentModel = effortOnly && !answeredOnce.current && modelStep?.title === CODEX_MODEL_TITLE
    ? modelStep.options.find((option) => /\s\(current\)$/u.test(option.label))
    : undefined;
  const advancingModel = !!currentModel || (effortOnly && answered?.title === CODEX_MODEL_TITLE && !step);
  // The remembered rows stand in until the session draws its picker — for
  // OpenCode until its walk has listed the whole of it.
  const openCodeTab = isOpenCodeTab(agentLabel);
  const codexTab = agentFamily(tab.cmd) === "codex";
  const levelsLive = !!picker?.title?.startsWith(CODEX_LEVEL_TITLE);
  /** A walk is still putting the list together (`hidden`). */
  const walkedList = openCodeTab || copilot;
  const preview = picking && !effortOnly && !answered && !effortFor && (!picker || (walkedList && !!step?.hidden))
    ? rememberedStep
    // Codex's effort chip: its kept levels for the current model, while the
    // model list is still being passed through to the live levels.
    : picking && effortOnly && codexTab && !levelsLive && !levelsDrawn ? rememberedStep : null;
  useEffect(() => { if (picking && levelsLive) setLevelsDrawn(true); }, [picking, levelsLive]);
  // A model with no slider (every Claude model Antigravity offers) is accepted
  // as soon as the walk lands: there is nothing left to ask.
  // A model outside the account's plan takes no Enter (the dialog stays up and
  // names why): the walk stops on it and the list shows the dialog's reason.
  useEffect(() => {
    if (!picking || !effortFor || !landed || !picker || effortStep) return;
    setEffortFor(null);
    if (picker.options[picker.current]?.unavailable) return;
    setAnswered({ title: picker.title, options: picker.options });
    void typeKeysNow.current(["\r"]).catch(() => setAnswered(null));
  }, [picking, effortFor, landed, picker, effortStep]);
  useEffect(() => {
    if (!picking) return;
    if (effortFor && picker && !step) {
      // The walk's keys have not landed: if they never do, give the list back.
      const stuck = setTimeout(() => setEffortFor(null), PICKER_WAIT_MS);
      return () => clearTimeout(stuck);
    }
    if (step) {
      sawPicker.current = true;
      if (answered) setAnswered(null);
      return;
    }
    // The answered list is still up: the keys have not landed. Give it back
    // if they never do.
    if (answered && picker) {
      const stuck = setTimeout(() => setAnswered(null), PICKER_WAIT_MS);
      return () => clearTimeout(stuck);
    }
    if (sawPicker.current) {
      // Gone: answered (a next step may still come), picked in the terminal,
      // or dismissed there.
      if (!answered) {
        finish();
        return;
      }
      const next = setTimeout(finish, NEXT_STEP_WAIT_MS);
      return () => clearTimeout(next);
    }
    // Never drawn: the session may have no picker, or was busy.
    const never = setTimeout(() => {
      closeUnread();
      finish();
    }, PICKER_WAIT_MS);
    return () => clearTimeout(never);
  }, [picking, step, picker, answered, effortFor, finish, closeUnread]);

  const open: SessionPicker["open"] = (next = "/model", options) => {
    if (picking || (next === "/model" ? !modelPickOffered(tab) : agentFamily(tab.cmd) !== "codex")) return;
    const openCode = isOpenCodeTab(agentLabel);
    // Codex's effort is its model list's next step; OpenCode's a list of its own.
    const directEffort = next === "/model" && (agentFamily(tab.cmd) === "codex" || openCode) && !!options?.effortOnly;
    const thisOpening = ++opening.current;
    closing.current += 1;
    setCommand(next);
    setEffortOnly(directEffort);
    sawPicker.current = false;
    answeredOnce.current = false;
    rowsKept.current = false;
    setAnswered(null);
    setPicker(null);
    setSlider(null);
    setEffortFor(null);
    setRememberedStep(null);
    setHeldPick(null);
    setLevelsDrawn(false);
    setPreviewFromCatalog(false);
    if (next === "/model" && tab.cmd && scope && runsHere) {
      const agent = tab.cmd;
      const catalog = invoke<ModelCatalog | null>("model_catalog", { agent }).catch(() => null);
      // This scope's rows drawn by this build's own picker first (its labels
      // are the picker's), else what the CLI printed on its own.
      const fromCatalog = (step: SelectStep | null) => (step ? { step, catalog: true } : null);
      const shown = directEffort
        ? codexTab ? catalog.then((kept) => fromCatalog(catalogEffortStep(kept, options?.model))) : Promise.resolve(null)
        : Promise.all([invoke<ModelRows | null>("remembered_model_rows", { agent, scope }).catch(() => null), catalog])
          .then(([rows, kept]) => {
            const drawn = modelRowsStep(rows);
            return drawn ? { step: drawn, catalog: false } : fromCatalog(modelRowsStep(kept));
          });
      void shown.then((picked) => {
        if (opening.current !== thisOpening || !picked) return;
        setRememberedStep((now) => now ?? picked.step);
        setPreviewFromCatalog(picked.catalog);
      });
    }
    const term = terminalFor(ptyId);
    const viewport = term ? bufferRows(term.buffer.active, term.rows) : [];
    const sent = openCode
      ? typeKeys(directEffort ? openCodeVariantKeys(viewport) : openCodeModelKeys(viewport))
      : tab.scheduleTargetId
        ? submitScheduledAgentCommand(tab.scheduleTargetId, next)
        : Promise.reject(new Error("no agent input"));
    setPicking(true);
    void sent.catch(() => { if (opening.current === thisOpening) finish(); });
  };
  useEffect(() => {
    if (!picking || !modelStep || !currentModel || answeredOnce.current) return;
    answeredOnce.current = true;
    const thisOpening = opening.current;
    setAnswered(modelStep);
    // A redraw or a click on Close can happen between moving the highlight
    // and pressing Enter. Only confirm the row Codex still marks current.
    void typeKeysNow.current(modelPickKeys(modelStep, currentModel, agentLabel), (key) => {
      if (opening.current !== thisOpening) return false;
      const term = terminalFor(ptyId);
      const live = term && readModelPicker(term.buffer.active, agentLabel);
      return !!live && live.title === CODEX_MODEL_TITLE
        && (key !== "\r" || live.options.find((option) => option.index === live.current)?.label === currentModel.label);
    }).catch(() => { if (opening.current === thisOpening) setAnswered(null); });
  }, [picking, modelStep, currentModel, agentLabel, ptyId]);
  /** Answer row `index` of the live step. */
  const answerLive = (index: number) => {
    if (!step) return;
    const option = step.options.find((entry) => entry.index === index);
    if (!option || option.unavailable) return;
    answeredOnce.current = true;
    if (copilot && picker) {
      // Mid-walk the list is not all known: held, by its label, until it is
      // and the walk's keys have stopped.
      if (copilotWalk.current?.walking()) {
        setHeldPick({ label: option.label, ...(option.description ? { description: option.description } : {}) });
        return;
      }
      copilotWalk.current?.hold();
      const at = picker.options[picker.current]?.number;
      if (at === undefined) return;
      setEffortFor({ number: option.number, label: option.label });
      const keys = selectMoveKeys(at, option.number);
      if (keys.length > 0) void typeKeys(keys).catch(() => setEffortFor(null));
      return;
    }
    if (antigravity && picker) {
      if (effortStep && slider) {
        // The slider's own ←/→, then the Enter that applies model and effort.
        setAnswered({ title: picker.title, options: picker.options });
        setEffortFor(null);
        void typeKeys([...antigravityEffortKeys(slider.current, index), "\r"]).catch(() => setAnswered(null));
        return;
      }
      // The tap only walks the highlight to the model; the effort it offers is
      // the next step.
      const at = picker.options[picker.current]?.number;
      if (at === undefined) return;
      setEffortFor({ number: option.number, label: option.label });
      const keys = selectMoveKeys(at, option.number);
      if (keys.length > 0) void typeKeys(keys).catch(() => setEffortFor(null));
      return;
    }
    // No walk key may follow the answer's into the session.
    walk.current?.hold();
    setAnswered({ title: step.title, options: step.options });
    void typeKeys(modelPickKeys(step, option, agentLabel)).catch(() => setAnswered(null));
  };
  const choose = (index: number) => {
    if (advancingModel && !preview) return;
    if (!preview) {
      answerLive(index);
      return;
    }
    // A remembered row: held until the live picker draws it.
    const row = preview.options.find((entry) => entry.index === index);
    if (row && !row.unavailable) setHeldPick({ label: row.label, ...(row.description ? { description: row.description } : {}) });
  };
  const close = () => {
    walk.current?.hold();
    copilotWalk.current?.hold();
    // The picker is the session's own: close it there too.
    // `closePicker`: its Esc must never reach a running turn.
    if (openCodeTab && !picker) closeUnread();
    else {
      const run = ++closing.current;
      const ours = () => closing.current === run;
      const read = () => {
        const term = terminalFor(ptyId);
        return term ? readModelPicker(term.buffer.active, agentLabel) : null;
      };
      // Prompts stay refused until the session's picker is really gone.
      const release = scheduleTargetId ? holdSessionPicker(scheduleTargetId) : undefined;
      closePicker({
        shown: picker,
        answered,
        read,
        pickersOnly: openCodeTab || copilot || antigravity,
        ours,
        escape: (up) => { void typeKeysNow.current(["\u001b"], () => ours() && read()?.title === up.title).catch(() => {}); },
        hold: () => {},
        done: release,
      });
    }
    finish();
  };

  // Keep the opening's model list for the next one once it has stopped
  // changing, and only before anything was answered in it (a held row answered
  // at once leaves the kept list as it was). OpenCode's is kept once its walk
  // has listed all of it.
  useEffect(() => {
    if (!picking || !rememberRows || !step || effortFor || answeredOnce.current || rowsKept.current) return;
    if (walkedList && step.hidden) return;
    const keep = setTimeout(() => {
      rowsKept.current = true;
      if (rememberedStep && sameModelRows(rememberedStep, step)) return;
      void invoke("remember_model_rows", { agent: tab.cmd, scope, rows: modelRowsOf(step) }).catch(() => {});
    }, KEEP_SETTLE_MS);
    return () => clearTimeout(keep);
  }, [picking, rememberRows, step, effortFor, walkedList, rememberedStep, tab.cmd, scope]);
  const answerNow = useRef(answerLive);
  answerNow.current = answerLive;
  // The live list is in: answer the remembered row held for it, by label —
  // or drop it once the whole list is in without it.
  // A kept reasoning level waits for Codex's own levels: the model list goes by first.
  useEffect(() => {
    if (!heldPick || !step) return;
    if (effortOnly && codexTab && !step.title?.startsWith(CODEX_LEVEL_TITLE)) return;
    // Copilot's tap walks the highlight, which its walk's own ↓ would move on.
    if (copilot && step.hidden) return;
    const index = liveModelPick(step, heldPick);
    if (index === null && openCodeTab && step.hidden) return;
    setHeldPick(null);
    if (index !== null) answerNow.current(index);
  }, [heldPick, step, openCodeTab, copilot, effortOnly, codexTab]);

  const liveShown = step ?? (effortFor && picker ? { title: picker.title, options: picker.options } : answered && picker ? answered : null);
  return {
    picking,
    command,
    picker,
    step: advancingModel ? null : step,
    // The model list stays up while the highlight walks to a tapped model.
    shownStep: preview ?? (advancingModel ? null : liveShown),
    remembered: !!preview,
    fromCatalog: !!preview && previewFromCatalog,
    busy: !!heldPick || (!preview && (advancingModel || !!answered || !step)),
    listing: walkedList && !!step?.hidden,
    open,
    choose,
    close,
  };
}
