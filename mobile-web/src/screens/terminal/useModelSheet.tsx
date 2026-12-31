// The phone's model chip and its sheet: the state both halves of the picker's
// reading share (`useModelPicker`, `useModelPickerAnswers`), the chip's label,
// and the sheet drawn from them.
import { useT } from "../../../../src/lib/i18n";
import { OptionSheet, type SheetOption } from "../../components/OptionSheet";
import { useEffect, useRef, useState, type CSSProperties, type MutableRefObject } from "react";
import { type TabRow } from "../../api";
import { type ReadableLine } from "../../terminal/readableScreen";
import { liveModelPick } from "../../terminal/modelRows";
import { statusModelTag, type SessionStatus } from "../../terminal/statusLine";
import { transcriptModelTag } from "../../../../src/lib/agents/agentModel";
import { type SelectStep } from "../../terminal/selectPrompt";
import { isCopilotTab } from "../../terminal/copilotStatus";
import { isMuseTab } from "../../terminal/muse";
import { isOpenCodeTab } from "../../terminal/openCodeMini";
import { groupOpenCodeModels, isOpenCodeModelList, openCodeModelGroupTitle } from "../../terminal/openCodeModelGroups";
import { isAntigravityTab } from "../../terminal/antigravity";
import { isCursorTab } from "../../terminal/cursorAgent";
import { CLAUDE_EFFORTS } from "../../../../shared/claudeEfforts";
import { agentWork } from "../../terminal/agentBusy";
import { isUntested } from "../../../../src/lib/untested";
import { useModelPicker, useModelPickerAnswers } from "./useModelPicker";
import { type ComposerSend } from "./composerTypes";

/** A model tag's trailing ` · <level>`, one of Claude's `/effort` levels. */
const CLAUDE_EFFORT_SUFFIX = new RegExp(` · (${CLAUDE_EFFORTS.join("|")})$`, "u");

/** The model sheet's state, the session's own picker behind it and the taps
 * that answer it. */
export function useModelSheet({
  tab, pickModel, bare, connected, agentLabel, write, viewportRows, screenNow, liveScreen,
  commandSentAt, settleQueue, clearPending, deliver, sendAgentText,
}: {
  tab: TabRow;
  /** The tab card's model was tapped: the sheet opens once the session has drawn. */
  pickModel: boolean;
  bare: boolean;
  connected: boolean;
  agentLabel: string;
  write: MutableRefObject<(value: string, prompt?: number) => boolean>;
  viewportRows: MutableRefObject<() => string[]>;
  screenNow: MutableRefObject<() => ReadableLine[]>;
  liveScreen: ReadableLine[];
  commandSentAt: MutableRefObject<number>;
  settleQueue: MutableRefObject<{ writes: string[]; prompt?: number; settles: boolean }[]>;
  clearPending: ComposerSend["clearPending"];
  deliver: ComposerSend["deliver"];
  sendAgentText: ComposerSend["sendAgentText"];
}) {
  /** Whether the model sheet is up. It opens on the tap that sends `/model`,
   * before the session has drawn the picker it lists. */
  const [modelSheet, setModelSheet] = useState(false);
  /** The chip was tapped while the session waits on a dialog: nothing was
   * sent, and the sheet only says that the dialog comes first. */
  const [modelBlocked, setModelBlocked] = useState(false);
  /** The step a tap answered, while the session is still painting it. A
   * multi-step dialog draws its next list in the same place, so the sheet
   * holds until what is on screen is a *different* list (`sameSelectStep`) —
   * or until nothing is, which is where the dialog ends. */
  const [answered, setAnswered] = useState<SelectStep | null>(null);
  /** Every row of the step on screen seen since the sheet opened. A windowed
   * picker (Claude Code's, at 24 lines, draws three of its five models) is
   * only ever a slice, so the list is what the slices add up to. */
  const [knownStep, setKnownStep] = useState<SelectStep | null>(null);
  /** The rows this CLI build's picker drew last time (`getModelRows`), listed
   * until the session draws its own; the one tapped among them, answered in
   * the live picker by its label once it is all there; whether this opening
   * answered its first list yet (Codex's next list is reasoning levels, not
   * models), and the list last kept for the next opening. */
  const [rememberedStep, setRememberedStep] = useState<SelectStep | null>(null);
  const [heldPick, setHeldPick] = useState<string | null>(null);
  const sheetAnswered = useRef(false);
  const keptStep = useRef<SelectStep | null>(null);
  /** The walk that makes a windowed picker draw the rows it hides: the row the
   * highlight started on, and the row the last arrow keys were sent to. The
   * highlight goes back where it was once every row is listed. */
  const [reveal, setReveal] = useState<{ origin: number; target: number } | null>(null);
  /** A walk whose keys never showed on screen is not tried again until the
   * sheet reopens; the rows already seen stay listed. */
  const revealStuck = useRef(false);
  /** Antigravity keeps the model and its effort on one dialog, and draws the
   * effort slider only for the row its highlight is on: the model a tap chose,
   * while the highlight is still walking there. Nothing is accepted until the
   * walk lands and the effort it then offers has been read. */
  const [effortFor, setEffortFor] = useState<{ number: number; label: string } | null>(null);
  /** The model the sheet is asking the effort for, once the walk has landed. */
  const [effortStep, setEffortStep] = useState<string | null>(null);
  /** Claude's effort (`/effort <level>`), a row of levels in the model sheet:
   * the level just sent stands until the session's own status or spinner
   * names one. */
  const [effortPicked, setEffortPicked] = useState("");
  /** Whether the picker was ever on screen while the model sheet was open —
   * only then does its disappearance mean the dialog is done. */
  const sawPicker = useRef(false);
  useEffect(() => {
    setModelSheet(false);
    setModelBlocked(false);
    setEffortPicked("");
    setAnswered(null);
    setKnownStep(null);
    setRememberedStep(null);
    setHeldPick(null);
    setReveal(null);
    sawPicker.current = false;
  }, [tab.id]);
  const openCode = tab.kind === "agent" && isOpenCodeTab(agentLabel);
  const antigravity = tab.kind === "agent" && isAntigravityTab(agentLabel);
  const cursorAgent = tab.kind === "agent" && isCursorTab(agentLabel);
  const copilot = tab.kind === "agent" && !openCode && (isCopilotTab(agentLabel) || isMuseTab(agentLabel));
  const {
    openCodeWalk, copilotWalk, picker, closeSessionPicker, pickerStep, listedStep, listSettled, modelPreview, pickerAt, effortSlider,
  } = useModelPicker({
    write, viewportRows, liveScreen, modelSheet, setModelSheet, answered, setAnswered, knownStep,
    setKnownStep, rememberedStep, setReveal, reveal, revealStuck, effortFor, effortStep, sawPicker,
    clearPending, deliver, agentLabel, openCode, antigravity, cursorAgent, copilot, screenNow, commandSentAt, tabId: tab.id,
  });
  const { selectModel, chooseModel, chooseEffort } = useModelPickerAnswers({
    tab, pickModel, bare, connected, liveScreen, modelSheet, setModelSheet, setAnswered, answered,
    setKnownStep, setRememberedStep, rememberedStep, setHeldPick, heldPick, sheetAnswered, keptStep,
    setReveal, reveal, revealStuck, effortFor, setEffortFor, setEffortStep, effortStep, sawPicker,
    clearPending, deliver, sendAgentText, openCode, antigravity, copilot, openCodeWalk, copilotWalk, pickerStep,
    listedStep, listSettled, modelPreview, pickerAt, effortSlider, viewportRows, screenNow, agentLabel, setModelBlocked,
  });
  const closeModelSheet = () => {
    openCodeWalk.current?.hold();
    // A `/model` still waiting to be typed would open the dialog after all.
    settleQueue.current = settleQueue.current.filter((message) => !message.settles || !message.writes.some((write) => /^[^a-z]*\/model[^a-z]*$/u.test(write)));
    // Closed mid-walk, the reveal's queued arrow keys would follow the Esc
    // into the composer, where ↑ recalls old prompts from history: dropped.
    // An answer's keys are not: its Enter is what closes the dialog.
    if (!answered) clearPending();
    closeSessionPicker();
    setModelSheet(false);
    setAnswered(null);
    setReveal(null);
    setEffortFor(null);
    setEffortStep(null);
    setHeldPick(null);
  };
  /** Claude takes the level as `/effort <level>`; the other CLIs set it on
   * their `/model` picker's next step, which the model sheet already walks.
   * The sheet closes first, and with it the session's `/model` dialog: the
   * command waits until the dialog is gone as behind a command settling, so it
   * is not typed into the dialog or read with its Esc as one Alt key. */
  const chooseEffortLevel = (level: string) => {
    if (!connected) return;
    closeModelSheet();
    if (sendAgentText(`/effort ${level}`)) setEffortPicked(level);
  };
  return {
    openCode, antigravity, cursorAgent, copilot, modelSheet, modelBlocked, setModelBlocked, selectModel, chooseModel, chooseEffort,
    chooseEffortLevel, closeModelSheet, picker, pickerStep, listedStep, modelPreview, effortSlider,
    answered, heldPick, reveal, effortFor, effortStep, effortPicked,
  };
}

/** The model chip's words, and the effort level beside them. */
export function useModelChip({
  tab, t, bare, agentLabel, agentKey, antigravity, status, sessionWork, storedModelId, effortPicked,
}: {
  tab: TabRow;
  t: ReturnType<typeof useT>;
  bare: boolean;
  agentLabel: string;
  agentKey: string;
  antigravity: boolean;
  status: SessionStatus | null;
  sessionWork: ReturnType<typeof agentWork>;
  /** The model the stored session last answered with. */
  storedModelId: string | undefined;
  effortPicked: string;
}) {
  /** The model the session's own status line names, kept while the screen
   * shows none — the desktop keeps its reading the same way (`screenByTab`),
   * so a dialog over the footer does not drop the chip to an older answer's
   * model while the tab's card still says the current one. */
  const screenModel = statusModelTag(status);
  const [shownScreenModel, setShownScreenModel] = useState(screenModel);
  if (screenModel && screenModel !== shownScreenModel) setShownScreenModel(screenModel);
  /** The model chip's label, read exactly as the desktop reads the tag its
   * tab cards carry (`agentTabModelTag`): the model the session prints, by
   * the one composition (`statusModelTag`); while the screen shows none (a
   * dialog, output mid-scroll), the last one it did; else the stored
   * session's model by the one fallback (`transcriptModelTag`); else the
   * tab's published tag. */
  const modelChip = shownScreenModel
    ?? (storedModelId ? transcriptModelTag(storedModelId, /^claude$/iu.test(agentLabel) ? "claude" : isAntigravityTab(agentLabel) ? "antigravity" : undefined) : undefined)
    ?? tab.agent_model
    ?? t("terminal.reader.model");
  /** What the effort chip names: the session's own reading first (status
   * line, then the spinner's `with high effort`), else the level just sent. */
  const effortNow = status?.effort ?? sessionWork?.effort ?? (effortPicked || undefined);
  const effortOffered = tab.kind === "agent" && !tab.local_model && !bare && agentKey === "claude";
  /** Antigravity prints its effort in the footer beside the model, and the
   * chip shows it the same way as Claude's: the model, then the level as a gauge. */
  const effortGauge = effortOffered || (antigravity && !tab.local_model && !bare);
  /** The model chip: the model, then the level as a gauge. The tag's own
   * ` · <level>` (`statusModelTag`) is taken off, since it may be older than
   * the level just sent; other CLIs keep the tag as it is. */
  const effortTagged = effortGauge ? CLAUDE_EFFORT_SUFFIX.exec(modelChip) : null;
  const chipModel = effortTagged ? modelChip.slice(0, effortTagged.index) : modelChip;
  const chipEffort = effortGauge ? effortNow ?? effortTagged?.[1] : undefined;
  return { modelChip, chipModel, chipEffort, effortOffered };
}

/** The model sheet itself: the picker's rows, or Antigravity's effort step. */
export function ModelSheet({ tab, agentLabel, connected, chip: { chipEffort, effortOffered }, models }: {
  tab: TabRow;
  agentLabel: string;
  connected: boolean;
  chip: ReturnType<typeof useModelChip>;
  models: ReturnType<typeof useModelSheet>;
}) {
  const t = useT();
  const {
    openCode, antigravity, cursorAgent, copilot, chooseModel, chooseEffort, chooseEffortLevel,
    closeModelSheet, picker, pickerStep, listedStep, modelPreview, effortSlider, answered, heldPick,
    reveal, effortFor, effortStep, modelBlocked, setModelBlocked,
  } = models;
  /** What the sheet paints: the live step, or — between the tap and the
   * session's redraw — the answered one, listed but not tappable, so the sheet
   * does not blink empty on the way to the next step. */
  const shownStep = modelPreview ?? listedStep ?? (answered && picker ? answered : null);
  /** The highlighted row — where it was before a reveal walk moved it; over
   * the remembered rows, the one with the live row's label. */
  const liveAt = reveal?.origin ?? picker?.options[picker.current]?.number;
  const liveLabel = listedStep?.options.find((option) => option.number === liveAt)?.label;
  const previewAt = modelPreview && liveLabel ? liveModelPick(modelPreview, { label: liveLabel }) : null;
  const shownAt = modelPreview ? (previewAt === null ? undefined : modelPreview.options[previewAt]?.number) : liveAt;
  const pickerOptionsRaw: SheetOption[] = (shownStep?.options ?? []).map((option) => ({
    key: String(option.number),
    label: option.label,
    description: option.description ?? (option.unavailable ? t("terminal.reader.modelUnavailable") : undefined),
    current: option.number === shownAt,
    disabled: option.unavailable,
  }));
  const pickerOptions = tab.kind === "agent" && isOpenCodeModelList(agentLabel, shownStep?.title)
    ? groupOpenCodeModels(pickerOptionsRaw).flatMap((group) => group.options.map((option) => ({
      ...option, group: openCodeModelGroupTitle(group, t),
    })))
    : pickerOptionsRaw;
  /** Antigravity's effort step: the stops its slider is drawing for the model
   * the sheet just walked to, in its own words. */
  const effortOptions: SheetOption[] = (effortStep && effortSlider ? effortSlider.stops : []).map((stop, index) => ({
    key: String(index),
    label: stop.label,
    description: stop.description,
    current: index === effortSlider?.current,
  }));
  /** Antigravity's slider for the model the session is on. Its dialog draws
   * the slider only for the highlighted row, and the highlight opens on the
   * `(current)` one, so the stops are offered under the models while the
   * highlight is there. Mid-walk, or after a tap, the stops belong to another
   * row and are not shown. */
  const highlighted = pickerStep?.options[pickerStep.current];
  const antigravityStops = antigravity && !effortStep && !effortFor && !reveal && !answered
    && highlighted?.description === "(current)" && effortSlider && effortSlider.stops.length > 1
    ? effortSlider
    : null;
  /** Claude's levels in the model sheet, under the models as the CLI's own
   * `/model` dialog draws its effort line: one tap sends `/effort <level>`
   * and closes the sheet. The model chip carries the level instead of a chip
   * of its own. */
  const effortRow = effortOffered && <section className="model-effort" aria-label={t("terminal.reader.effortTitle")}>
    <h3 className="option-list-group">{t("terminal.reader.effortTitle")}{isUntested("mobile.model.claudeEffort") && <span className="untested">{t("mobile.focus.untested")}</span>}</h3>
    <div className="model-effort-levels">{CLAUDE_EFFORTS.map((level) => <button
      key={level}
      className={level === chipEffort ? "current" : undefined}
      aria-current={level === chipEffort || undefined}
      aria-label={level === "auto" ? t("terminal.reader.effortAuto") : t("terminal.reader.effort", { effort: level })}
      disabled={!connected}
      onClick={() => chooseEffortLevel(level)}
    >{level}</button>)}</div>
    <p className="sheet-note">{t("terminal.reader.effortNote")}</p>
  </section>
    /* Antigravity's stops for the current model: a tap moves its slider and
     * presses the Enter that applies the model and the effort together. */
    || antigravityStops && <section className="model-effort" aria-label={t("terminal.reader.effortTitle")}>
      <h3 className="option-list-group">{t("terminal.reader.effortTitle")}{isUntested("mobile.model.antigravityEffort") && <span className="untested">{t("mobile.focus.untested")}</span>}</h3>
      <div className="model-effort-levels" style={{ "--effort-levels": antigravityStops.stops.length } as CSSProperties}>{antigravityStops.stops.map((stop, index) => <button
        key={stop.label}
        className={index === antigravityStops.current ? "current" : undefined}
        aria-current={index === antigravityStops.current || undefined}
        aria-label={t("terminal.reader.effort", { effort: stop.label })}
        disabled={!connected}
        onClick={() => chooseEffort(String(index))}
      >{stop.label}</button>)}</div>
      <p className="sheet-note">{antigravityStops.stops[antigravityStops.current]?.description ?? t("mobile.model.effortHint")}</p>
    </section>;
  if (modelBlocked) {
    return <div className="sheet-lift"><OptionSheet
      title={t("terminal.reader.modelTitle")}
      note={isUntested("agents.antigravity.terms") ? { text: t("mobile.focus.untested") } : undefined}
      options={[]}
      waiting={t("mobile.model.dialogFirst")}
      busy={false}
      onPick={() => {}}
      onClose={() => setModelBlocked(false)}
    /></div>;
  }
  return <div className="sheet-lift">{effortStep
      ? <OptionSheet
        title={t("mobile.model.effortTitle", { model: effortStep })}
        note={{ text: isUntested("mobile.model.effort")
          ? `${t("mobile.model.effortHint")} · ${t("mobile.focus.untested")}`
          : t("mobile.model.effortHint") }}
        options={effortOptions}
        waiting={t(connected ? "mobile.model.waitingSession" : "mobile.model.waitingConnection")}
        busy={effortOptions.length === 0}
        onPick={chooseEffort}
        onClose={closeModelSheet}
      />
      : <OptionSheet
        title={shownStep?.title ?? t("terminal.reader.modelTitle")}
        note={modelPreview
          ? { text: isUntested("agents.modelRows.remembered")
            ? `${t("terminal.reader.modelRemembered")} · ${t("mobile.focus.untested")}`
            : t("terminal.reader.modelRemembered") }
          : cursorAgent && isUntested("mobile.model.cursor")
          ? { text: t("mobile.focus.untested") }
          : openCode && (picker?.hidden || isUntested("agents.opencode.modelList"))
            ? { text: [
              ...(picker?.hidden ? [t("terminal.reader.modelListing")] : []),
              ...(isUntested("agents.opencode.modelList") ? [t("mobile.focus.untested")] : []),
            ].join(" · ") }
            : copilot && (picker?.hidden || isUntested(isMuseTab(agentLabel) ? "agents.muse.dialogs" : "agents.copilot.modelList"))
              ? { text: [
                ...(picker?.hidden ? [t("terminal.reader.modelListing")] : []),
                ...(isUntested(isMuseTab(agentLabel) ? "agents.muse.dialogs" : "agents.copilot.modelList") ? [t("mobile.focus.untested")] : []),
              ].join(" · ") }
              : antigravity && shownStep?.options.some((option) => option.unavailable) && isUntested("agents.antigravity.planModels")
                ? { text: t("mobile.focus.untested") }
                : undefined}
        options={pickerOptions}
        waiting={t(!connected
          ? "mobile.model.waitingConnection"
          : answered ? "mobile.model.waitingSession" : "terminal.reader.modelWaiting")}
        busy={modelPreview ? heldPick !== null : shownStep != null && (pickerStep == null || reveal != null || effortFor != null)}
        footer={effortRow}
        onPick={chooseModel}
        onClose={closeModelSheet}
      />}</div>;
}
