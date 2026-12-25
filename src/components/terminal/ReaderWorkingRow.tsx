import { useId, useState, type ReactNode } from "react";
import { useT } from "../../lib/i18n";
import type { ReaderLive } from "../../lib/agents/readerLive";
import type { SentPrompt } from "../../lib/agents/sentPrompts";
import { endTabHelper, type TabHelper } from "../../lib/window/tabHelpers";
import { useTabHelpersStore } from "../../stores/tabHelpers";
import { UntestedTag } from "../common/UntestedTag";
import { chatMoment, chatTime } from "../../../mobile-web/src/terminal/chatTimes";
import type { OpenCodeSubagentTarget } from "../../../mobile-web/src/terminal/openCodeSubagents";
import type { SubagentStep } from "../../../mobile-web/src/terminal/subagents";
import type { RunningShell, TranscriptEntry } from "../../../mobile-web/src/api";

/** A shell command sent to the background, where it runs on past the turn,
 * as a line under the working row: what it does (the agent's description,
 * else the command), and on a click the whole command — the terminal shows
 * only its first rows. */
export function RunningShellLine({ shell }: { shell: RunningShell }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const commandId = useId();
  const summary = shell.description || shell.command.split("\n", 1)[0];
  return (
    <div className="terminal-reader-shell">
      <button
        type="button"
        className="terminal-reader-working terminal-reader-shell-toggle"
        aria-expanded={open}
        aria-controls={commandId}
        title={t(open ? "terminal.reader.shellHide" : "terminal.reader.shellShow")}
        onClick={() => setOpen((shown) => !shown)}
      >
        <span className="terminal-reader-shell-mark" aria-hidden="true">$</span>
        <span>{t(shell.background ? "terminal.reader.shellBackground" : "terminal.reader.shellWorking")}</span>
        <small className="terminal-reader-shell-summary">{summary}</small>
        <UntestedTag id="terminal.reader.shellWorking" />
        <span className={open ? "terminal-reader-subagent-caret open" : "terminal-reader-subagent-caret"} aria-hidden="true">▾</span>
      </button>
      {open && (
        <pre id={commandId} className="terminal-reader-question-context terminal-reader-shell-command">
          {shell.command}{shell.cut && "…"}
        </pre>
      )}
    </div>
  );
}

/** The session's working row's hover: what the row's one line leaves out —
 * the model's whole name, the effort, when the turn began, the row's facts
 * spelled out, the shells running beside it and the prompts waiting. */
export function workingHoverOf({ live, entries, modelTag, seenEffort, use24h, runningShells, subagentsAtWork, queuedPrompts, t }: {
  live: ReaderLive;
  entries: readonly TranscriptEntry[];
  modelTag: string | undefined;
  seenEffort: string | undefined;
  use24h: boolean;
  runningShells: readonly RunningShell[];
  subagentsAtWork: readonly OpenCodeSubagentTarget[];
  queuedPrompts: readonly SentPrompt[];
  t: ReturnType<typeof useT>;
}): string | undefined {
  if (!live.working) return undefined;
  const prompt = [...entries].reverse().find((entry) => entry.kind === "prompt");
  const moment = chatMoment(prompt?.at);
  const model = (live.status?.model ?? modelTag)?.trim();
  const lines = [
    model && t("terminal.reader.workingHover.model", { model }),
    seenEffort && t("terminal.reader.workingHover.effort", { effort: seenEffort }),
    moment && t("terminal.reader.workingHover.started", { time: chatTime(moment, use24h) }),
    live.working.elapsed && t("terminal.reader.workingHover.elapsed", { time: live.working.elapsed }),
    live.working.tokens && t("terminal.reader.workingHover.tokens", { count: live.working.tokens }),
    ...runningShells.slice(0, 3).map((shell) => t("terminal.reader.workingHover.background", { command: shell.command.length > 80 ? `${shell.command.slice(0, 79)}…` : shell.command })),
    subagentsAtWork.length > 0 && t("terminal.reader.subagentsAtWork", { count: subagentsAtWork.length }),
    queuedPrompts.length > 0 && t("terminal.reader.workingHover.queued", { count: queuedPrompts.length }),
  ].filter(Boolean);
  return lines.length ? lines.join("\n") : undefined;
}

/** The working row at the chat's end: the open subagent's, the subagents still
 * at work after the session's turn, or the session's own. Drawn only while one
 * of them is. */
export function ReaderWorkingRow({ openStep, live, subagentModel, subagentFacts, openHelper, stopHelper, stopOpenSubagent, stopAllSubagents, subagentsAtWork, subagentStopping, subagentStopNote, workingLine, workingHover, sessionStop, stop }: {
  openStep: SubagentStep | undefined;
  live: ReaderLive;
  subagentModel: string | undefined;
  subagentFacts: string;
  /** The live helper the open conversation is. */
  openHelper: TabHelper | undefined;
  stopHelper: (() => void) | undefined;
  stopOpenSubagent: (() => void) | undefined;
  stopAllSubagents: (() => void) | undefined;
  subagentsAtWork: readonly OpenCodeSubagentTarget[];
  subagentStopping: boolean;
  subagentStopNote: ReactNode;
  workingLine: string;
  workingHover: string | undefined;
  /** The session's Stop, its subagents with it. */
  sessionStop: () => void;
  /** The session's own stop key. */
  stop: () => void;
}) {
  const t = useT();
  return <>
    {openStep ? (
      <div className="terminal-reader-working terminal-reader-agent-dock-working" role="status">
        <span className="terminal-reader-working-dots" aria-hidden="true"><i /><i /><i /></span>
        <span>{subagentModel ? t("terminal.reader.workingModel", { model: subagentModel }) : t("terminal.reader.working")}</span>
        {subagentFacts && <small>{subagentFacts} <UntestedTag id="terminal.reader.subagentWorkingFacts" /></small>}
        <UntestedTag id="terminal.reader.subagentWorking" />
        {/* OpenCode stops the one subagent through its Subagents panel.
            Elsewhere Esc stops the session's turn: nothing to stop while
            only a background subagent works on. */}
        {openHelper ? (
          <>
            <button type="button" className="terminal-reader-stop" onClick={stopHelper} title={t("tabHelper.stopHint")}>
              {t("terminal.reader.stop")}
            </button>
            <button type="button" className="terminal-reader-stop" onClick={() => useTabHelpersStore.getState().view(openHelper.id)} title={t("tabHelper.terminalHint")}>
              {t("tabHelper.terminal")}
            </button>
            <button type="button" className="terminal-reader-stop" onClick={() => void endTabHelper(openHelper.id).catch(() => {})} title={t("tabHelper.endHint")}>
              {t("tabHelper.end")}
            </button>
            <UntestedTag id="tabs.mcp.helperDock" />
          </>
        ) : openStep.helper ? null : stopOpenSubagent ? (
          <button type="button" className="terminal-reader-stop" onClick={stopOpenSubagent} disabled={subagentStopping} title={t("terminal.reader.subagentStopHint")}>
            {subagentStopping ? t("terminal.reader.subagentStopping") : t("terminal.reader.stop")}
            <UntestedTag id="terminal.reader.openCodeSubagentStop" />
          </button>
        ) : live.working && (
          <button type="button" className="terminal-reader-stop" onClick={stop} title={t("terminal.reader.stopHint")}>
            {t("terminal.reader.stop")}
          </button>
        )}
        {subagentStopNote}
      </div>
    ) : !live.working && stopAllSubagents ? (
      <div className="terminal-reader-working terminal-reader-agent-dock-working" role="status">
        <span className="terminal-reader-working-dots" aria-hidden="true"><i /><i /><i /></span>
        <span>{t("terminal.reader.subagentsAtWork", { count: subagentsAtWork.length })}</span>
        <button type="button" className="terminal-reader-stop" onClick={stopAllSubagents} disabled={subagentStopping} title={t("terminal.reader.stopAllSubagentsHint")}>
          {subagentStopping ? t("terminal.reader.subagentStopping") : t("terminal.reader.stopAllSubagents")}
        </button>
        <UntestedTag id="terminal.reader.openCodeSubagentStop" />
        {subagentStopNote}
      </div>
    ) : live.working && (
      <div className="terminal-reader-working terminal-reader-agent-dock-working" role="status" title={workingHover}>
        <span className="terminal-reader-working-dots" aria-hidden="true"><i /><i /><i /></span>
        <span>{workingLine}</span>
        {workingHover && <UntestedTag id="terminal.reader.workingHover" />}
        {(live.working.elapsed || live.working.tokens) && (
          <small>{[live.working.elapsed, live.working.tokens && t("terminal.reader.workingTokens", { count: live.working.tokens })].filter(Boolean).join(" · ")}</small>
        )}
        <button
          type="button"
          className="terminal-reader-stop"
          onClick={sessionStop}
          disabled={subagentStopping}
          title={t(subagentsAtWork.length > 0 ? "terminal.reader.stopWithSubagentsHint" : "terminal.reader.stopHint")}
        >
          {subagentStopping ? t("terminal.reader.subagentStopping") : t("terminal.reader.stop")}
        </button>
        {subagentStopNote}
      </div>
    )}
  </>;
}
