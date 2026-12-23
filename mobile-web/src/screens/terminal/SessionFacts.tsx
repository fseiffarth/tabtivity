// The facts row over the phone's composer: status lamp, model, mode, where the
// agent runs, the context left and the account's limits.
import { BranchIcon, MeterIcon } from "../../glyphs";
import { useT } from "../../../../src/lib/i18n";
import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from "react";
import { type SessionTranscript, type TabRow } from "../../api";
import { readFlag, writeFlag } from "../../prefs";
import { type SessionStatus } from "../../terminal/statusLine";
import { CONTEXT_LOW_PERCENT, contextMeterPercent } from "../../terminal/contextMeter";
import { sessionLimits } from "../../terminal/sessionUsage";
import { isCopilotTab } from "../../terminal/copilotStatus";
import { modeOffered } from "../../terminal/agentModes";
import { resetCountdown, resetText } from "../StatusSheet";
import { resolveResetAt, type LimitMeters } from "../../../../shared/usageReport";
import { isUntested } from "../../../../src/lib/untested";
import { useLimitsPoll } from "./useSessionChat";
import { useLocationSheet, useWorktreeSheet } from "./useAgentMoves";
import { useModeSheet } from "./useModeSheet";
import { useModelChip, useModelSheet } from "./useModelSheet";

/** The account's limits as this chat last read them, and how they are drawn. */
export function useSessionLimits(tab: TabRow) {
  /** The account's session (5h) and weekly windows, read off the same usage
   * panel the status sheet shows — the facts row prints them beside the
   * context figure. Empty until a read answers or for a CLI without one. */
  const [limits, setLimits] = useState<LimitMeters>({});
  const [limitBars, setLimitBars] = useState(() => readFlag("limitBars"));
  const toggleLimitBars = () => {
    setLimitBars(!limitBars);
    writeFlag("limitBars", !limitBars);
  };
  const [limitsNow, setLimitsNow] = useState(() => Date.now());
  const [limitsReadAt, setLimitsReadAt] = useState(() => Date.now());
  const rememberLimits = useCallback((next: LimitMeters, readAt?: number) => {
    setLimits(next);
    setLimitsReadAt(readAt ?? Date.now());
  }, []);
  useEffect(() => {
    setLimits({});
  }, [tab.id]);
  useLimitsPoll({ tab, setLimitsNow, rememberLimits });
  return { limits, limitBars, toggleLimitBars, limitsNow, limitsReadAt, rememberLimits };
}

export function SessionFacts({
  tab, agentLabel, connected, agentOccupied, status, storedUsage, contextLeft, accountLimits, lamp,
  statusSheet, setStatusSheet, altScreen, models, chip, modelPill, mode, worktree, location,
}: {
  tab: TabRow;
  agentLabel: string;
  connected: boolean;
  /** In a turn or waiting on an answer: nothing moves the session now. */
  agentOccupied: boolean;
  status: SessionStatus | null;
  storedUsage: SessionTranscript["usage"];
  contextLeft: string | undefined;
  accountLimits: ReturnType<typeof useSessionLimits>;
  lamp: string;
  statusSheet: boolean;
  setStatusSheet: Dispatch<SetStateAction<boolean>>;
  altScreen: boolean;
  models: ReturnType<typeof useModelSheet>;
  chip: ReturnType<typeof useModelChip>;
  /** The header carries the model instead (a tablet). */
  modelPill: boolean;
  mode: ReturnType<typeof useModeSheet>;
  worktree: ReturnType<typeof useWorktreeSheet>;
  location: ReturnType<typeof useLocationSheet>;
}) {
  const t = useT();
  const { limits, limitBars, toggleLimitBars, limitsNow, limitsReadAt } = accountLimits;
  const { openCode, modelSheet, selectModel } = models;
  const { modelChip, chipModel, chipEffort } = chip;
  const { modeSheet, modes, activeMode, openModeSheet } = mode;
  const { worktreeSheet, openWorktreeSheet, shownBranch } = worktree;
  const { locationSheet, openLocationSheet } = location;
  const contextMeter = contextMeterPercent(contextLeft);
  const limitTime = new Date(limitsNow);
  const fromPanel = !!(limits.session || limits.week);
  const selectedLimits = fromPanel ? limits : sessionLimits(storedUsage, limitTime);
  // A lone Fable row is also the weekly fallback; show it once, as Fable.
  const shownLimits = selectedLimits.fable && selectedLimits.week === selectedLimits.fable ? { ...selectedLimits, week: undefined } : selectedLimits;
  const readTime = fromPanel ? new Date(limitsReadAt) : limitTime;
  const sessionReset = shownLimits.session?.resets ? resetCountdown(shownLimits.session.resets, limitTime, readTime) : "";
  const weekReset = shownLimits.week?.resets ? resetCountdown(shownLimits.week.resets, limitTime, readTime) : "";
  const fableReset = shownLimits.fable?.resets ? resetCountdown(shownLimits.fable.resets, limitTime, readTime) : "";
  // A tap on either limit flips both between the percentage and a bar of
  // what is left; the phone keeps the choice.
  const limitFact = (meter: LimitMeters["session"], reset: string, key: "mobile.facts.session" | "mobile.facts.week" | "mobile.facts.fable", label: "mobile.facts.sessionLabel" | "mobile.facts.weekLabel" | "mobile.facts.fableLabel") => {
    if (!meter) return null;
    const resetAt = meter.resets ? resolveResetAt(meter.resets, readTime) : null;
    if (resetAt && resetAt.getTime() <= limitTime.getTime()) return null;
    const remaining = Math.max(0, Math.min(100, 100 - meter.percent));
    const percentText = t(key, { percent: Math.round(remaining) });
    return <button type="button" className={`fact-limit${meter.percent >= 90 ? " high" : ""}`} onClick={toggleLimitBars} aria-pressed={limitBars} aria-label={limitBars ? percentText : undefined} title={[meter.resets ? resetText(meter.resets, limitTime, readTime) : "", fromPanel && limitsReadAt < limitsNow - 180_000 ? t("agents.usage.readAge", { minutes: Math.floor((limitsNow - limitsReadAt) / 60_000) }) : ""].filter(Boolean).join("\n")}>
      {limitBars ? <>{t(label)}<span className="fact-limit-bar" aria-hidden="true"><span style={{ width: `${remaining}%` }} /></span></> : percentText}
      {reset && <> · {t("mobile.facts.resetIn", { time: reset })}</>}
      {fromPanel && limitsReadAt < limitsNow - 180_000 && <small> · {t("agents.usage.readAge", { minutes: Math.floor((limitsNow - limitsReadAt) / 60_000) })}</small>}
      {fromPanel && /codex/i.test(agentLabel) && isUntested("agents.codex.accountLimits") && <em className="untested">{t("mobile.newTab.untested")}</em>}
    </button>;
  };
  return (tab.kind === "agent" || status?.branch || contextLeft || shownLimits.session || shownLimits.week) && <div className="session-facts">
        {/* An agent tab's model, mode and status lead the row as tappable facts:
            the composer keeps the whole bar for the draft and its buttons.
            Status is its lamp alone and the model chip carries the effort as
            a gauge plus the level (its list is in the model sheet), so the row
            fits a phone's width; the full words stay their names. */}
        {tab.kind === "agent" && <>
          <button className="fact-action fact-status" onClick={() => setStatusSheet(true)} aria-haspopup="dialog" aria-expanded={statusSheet} title={t("mobile.facts.statusHint")} aria-label={t("terminal.reader.status.button")}><span className={`fact-lamp ${lamp}`} aria-hidden="true" /></button>
          {/* A local-model tab keeps the model it was launched on: the
              driver's list would only offer to move it off. */}
          {tab.local_model
            ? <span className="fact-model">{modelChip}</span>
            : !modelPill && <button className="fact-action" disabled={!connected} data-phone-hint="model" onClick={selectModel} aria-haspopup="dialog" aria-expanded={modelSheet} title={t("mobile.facts.modelHint")} aria-label={chipEffort ? `${chipModel} · ${t("terminal.reader.effort", { effort: chipEffort })}` : undefined}><span className="fact-action-label">{chipModel}</span>{chipEffort && <span className="fact-effort" aria-hidden="true"><MeterIcon size="1em" />{chipEffort}</span>}</button>}
          {modeOffered(agentLabel) && <button className={`fact-action${status?.mode === "plan" ? " fact-action-plan" : ""}`} disabled={!connected} data-phone-hint="mode" onClick={openModeSheet} aria-haspopup={modes.length > 0 ? "dialog" : undefined} aria-expanded={modes.length > 0 ? modeSheet : undefined} title={t(modes.length > 0 ? "mobile.facts.modeHint" : "mobile.facts.modeCycle")}><span className="fact-action-label">{status?.mode ?? activeMode ?? t("terminal.reader.mode")}</span></button>}
          {status?.mode === "plan" && isUntested("mobile.focus.planModeMark") && <em className="composer-untested">{t("mobile.focus.untested")}</em>}
          {openCode && altScreen && status && isUntested("mobile.focus.openCodeComposer") && <em className="composer-untested">{t("mobile.focus.untested")}</em>}
          {tab.kind === "agent" && isCopilotTab(agentLabel) && status && isUntested("mobile.focus.copilotStatus") && <em className="composer-untested">{t("mobile.focus.untested")}</em>}
          {(isUntested("mobile.design.rounded") || isUntested("mobile.focus.flatAnswers")) && <em className="composer-untested">{t("mobile.focus.untested")}</em>}
        </>}
        {tab.worktree && <span className="fact-worktree" title={t("terminal.reader.worktreeHint")}>{t("terminal.reader.worktree", { name: tab.worktree.label })}</span>}
        {/* As on the desktop Reader: the branch moves the agent to another
            worktree of the project, where the move applies. */}
        {tab.worktree_movable
          ? <button className="fact-action" disabled={!connected || agentOccupied} onClick={openWorktreeSheet} aria-haspopup="dialog" aria-expanded={worktreeSheet} title={t("terminal.reader.worktreeSwitchHint")}><span className="fact-action-label">⎇ {shownBranch ?? t("terminal.reader.worktreeButton")}</span></button>
          : status?.branch && <span className="fact-branch"><BranchIcon size="1em" /> {status.branch}</span>}
        {tab.worktree_movable && isUntested("mobile.facts.worktreeSwitch") && <em className="composer-untested">{t("mobile.focus.untested")}</em>}
        {/* As the desktop tab's ⌂/☁ badge: where a remote project's agent runs. */}
        {tab.location_movable && <button className="fact-action" disabled={!connected || agentOccupied} onClick={openLocationSheet} aria-haspopup="dialog" aria-expanded={locationSheet} title={t("mobile.location.hint")}><span className="fact-action-label">{tab.on_host && tab.host_label ? t("mobile.location.remoteNamed", { name: tab.host_label }) : t(tab.on_host ? "mobile.location.remote" : "mobile.location.here")}</span></button>}
        {tab.location_movable && isUntested("mobile.facts.locationSwitch") && <em className="composer-untested">{t("mobile.focus.untested")}</em>}
        {/* Context left reads as the limits do: its words, or with their
            bar toggle on a bar of what is left. */}
        {contextLeft && (contextMeter == null
          ? <span className="fact-context">{t("terminal.reader.contextLeft", { percent: contextLeft })}</span>
          : <button type="button" className={`fact-context${contextMeter <= CONTEXT_LOW_PERCENT ? " high" : ""}`} onClick={toggleLimitBars} aria-pressed={limitBars} aria-label={limitBars ? t("terminal.reader.contextLeft", { percent: contextLeft }) : undefined}>
            {limitBars ? <>{t("terminal.reader.contextLabel")}<span className="fact-limit-bar" aria-hidden="true"><span style={{ width: `${contextMeter}%` }} /></span></> : t("terminal.reader.contextLeft", { percent: contextLeft })}
          </button>)}
        {contextLeft && contextMeter != null && isUntested("terminal.reader.contextMeter") && <em className="composer-untested">{t("mobile.focus.untested")}</em>}
        {limitFact(shownLimits.session, sessionReset, "mobile.facts.session", "mobile.facts.sessionLabel")}
        {limitFact(shownLimits.week, weekReset, "mobile.facts.week", "mobile.facts.weekLabel")}
        {limitFact(shownLimits.fable, fableReset, "mobile.facts.fable", "mobile.facts.fableLabel")}
        {(shownLimits.session || shownLimits.week) && isUntested("mobile.facts.limitBars") && <em className="composer-untested">{t("mobile.focus.untested")}</em>}
        {(sessionReset || weekReset) && isUntested("mobile.facts.limitResets") && <em className="composer-untested">{t("mobile.focus.untested")}</em>}
      </div>;
}
