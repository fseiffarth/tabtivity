// A subagent's own conversation in the phone's chat view.
import { useT } from "../../../../src/lib/i18n";
import { RunningShells, shownShells } from "../../components/RunningShells";
import { useEffect, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { type TranscriptEntry } from "../../api";
import { type TerminalViewChoice } from "../../prefs";
import {
  compactTokens, openSubagentRunning, siblingPosition, workingElapsed, workingModelName,
  type SubagentStep,
} from "../../terminal/subagents";
import { isUntested } from "../../../../src/lib/untested";
import { useSubagentReader } from "./useSessionChat";
import { TRANSCRIPT_STEP } from "./terminalShared";
import { TranscriptTurns } from "./TranscriptTurns";

export function SubagentChat({
  openStep, subagentPath, sessionEntries, sessionBusy, subTranscript, subagentEntries, subagentUp,
  subagentSibling, setSubLimit, openSubagentTurn, stopButton, planUntested, subagentUntested,
  shellsUntested, setView,
}: {
  openStep: SubagentStep;
  /** The subagents walked into, outermost first; `openStep` is the last. */
  subagentPath: readonly SubagentStep[];
  sessionEntries: TranscriptEntry[];
  sessionBusy: boolean;
  subTranscript: SubagentReader["subTranscript"];
  subagentEntries: TranscriptEntry[];
  subagentUp: SubagentReader["subagentUp"];
  subagentSibling: SubagentReader["subagentSibling"];
  setSubLimit: Dispatch<SetStateAction<number>>;
  openSubagentTurn: SubagentReader["openSubagentTurn"];
  /** The working row's Stop. */
  stopButton: ReactNode;
  planUntested: string;
  subagentUntested: string;
  shellsUntested: string;
  setView: Dispatch<SetStateAction<TerminalViewChoice>>;
}) {
  const t = useT();
  /** Where the open subagent stands among its siblings, and the conversation
   * the bar goes back up to. */
  const subagentPosition = openStep ? siblingPosition(openStep) : { index: -1, count: 0 };
  /** The open subagent at work: it has not reported back, and the session is
   * at work or it runs in the background. Its row names the subagent's own
   * model, not the session's. */
  const subagentWorking = openSubagentRunning(subagentPath, sessionEntries, sessionBusy);
  /** The working row's Stop, as the desktop Chat's: Esc stops the agent's
   * current turn. */
  const subagentModel = workingModelName(subTranscript?.model);
  /** What the subagent's working row says beside the dots, as the session's
   * does: how long since it was spawned (its entry's stamp, else its own
   * first record's) and the tokens its newest request carried. */
  const subagentStart = openStep?.at ?? (subTranscript && !subTranscript.truncated ? subTranscript.entries[0]?.at : undefined);
  const subagentTimed = subagentWorking && !!subagentStart;
  const [subagentNow, setSubagentNow] = useState(() => Date.now());
  // The elapsed time counts on by the second while the row is up.
  useEffect(() => {
    if (!subagentTimed) return;
    setSubagentNow(Date.now());
    const timer = window.setInterval(() => setSubagentNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [subagentTimed]);
  const subagentTokens = compactTokens(subTranscript?.tokens);
  const subagentFacts = [
    workingElapsed(subagentStart, subagentNow),
    subagentTokens ? t("mobile.focus.workingTokens", { count: subagentTokens }) : undefined,
  ].filter((fact): fact is string => !!fact);
  const subagentRowUntested = isUntested("mobile.subagent.working") || isUntested("mobile.subagent.workingFacts");
  const subagentParent = subagentPath.length > 1 ? subagentPath[subagentPath.length - 2].task : t("mobile.subagent.main");
  /** A subagent's conversation in the Reader: under a bar that goes back up
   * to the conversation it was opened from and steps through the subagents
   * beside it, laid out as the session is. Its first prompt is the task it
   * was given; the cards in it open its own subagents. */
  return <>
    <nav className="subagent-bar" aria-label={t("mobile.subagent.region")}>
      <button className="subagent-up" onClick={subagentUp} aria-label={t("mobile.subagent.back", { name: subagentParent })}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 6-6 6 6 6" /></svg>
      </button>
      <div className="subagent-title">
        <small>{openStep.role ?? t("mobile.subagent.region")}{subagentUntested && <em> · {subagentUntested}</em>}</small>
        <strong>{openStep.task || openStep.role}</strong>
      </div>
      {subagentPosition.count > 1 && <div className="subagent-steps">
        <button disabled={subagentPosition.index <= 0} onClick={() => subagentSibling(-1)} aria-label={t("mobile.subagent.previous")}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 6-6 6 6 6" /></svg>
        </button>
        <span>{t("mobile.subagent.position", { index: subagentPosition.index + 1, count: subagentPosition.count })}</span>
        <button disabled={subagentPosition.index >= subagentPosition.count - 1} onClick={() => subagentSibling(1)} aria-label={t("mobile.subagent.next")}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>
        </button>
      </div>}
    </nav>
    {!subTranscript
      ? <div className="readable-empty"><strong>{t("mobile.subagent.loading")}</strong></div>
      : !subTranscript.available
      ? <div className="readable-empty"><strong>{t("mobile.subagent.missing")}</strong><span>{t("mobile.subagent.missingHint")}</span><button onClick={subagentUp}>{t("mobile.subagent.back", { name: subagentParent })}</button></div>
      : subagentEntries.length === 0
      ? <div className="readable-empty"><strong>{t("mobile.subagent.empty")}</strong></div>
      : <div className="readable-lines chat transcript" data-testid="subagent-transcript">
          {subTranscript.truncated && <button className="readable-earlier" onClick={() => setSubLimit((limit) => limit + TRANSCRIPT_STEP)}>{t("mobile.transcript.earlier")}</button>}
          <TranscriptTurns entries={subagentEntries} cutLabel={t("mobile.transcript.cut")} promptLabel={t("mobile.transcript.prompt")} taskLabel={!subTranscript.truncated && subTranscript.entries[0]?.kind === "prompt" ? t("mobile.subagent.task") : undefined} planLabel={t("mobile.transcript.plan")} planUntested={planUntested} agentLabel={t("mobile.subagent.region")} agentUntested={subagentUntested} busy={subagentWorking} onOpenAgent={openSubagentTurn} />
          {subagentWorking && <div className="transcript-working" role="status" data-testid="subagent-working">
            <span className="transcript-working-dots" aria-hidden="true"><i /><i /><i /></span>
            {subagentModel ? t("mobile.focus.workingModel", { model: subagentModel }) : t("mobile.focus.working")}
            {(subagentFacts.length > 0 || subagentRowUntested) && <small className="transcript-working-facts">
              {subagentFacts.join(" · ")}
              {subagentRowUntested && <em>{subagentFacts.length > 0 && " · "}{t("mobile.focus.untested")}</em>}
            </small>}
            {/* Esc stops the session's turn: nothing to stop while only a
                background subagent works on. */}
            {sessionBusy && stopButton}
          </div>}
          <RunningShells shells={shownShells(subTranscript.shells)} untested={shellsUntested} onShowTerminal={() => setView("terminal")} />
        </div>}
  </>;
}

type SubagentReader = ReturnType<typeof useSubagentReader>;
