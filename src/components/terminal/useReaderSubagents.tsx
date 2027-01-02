import { useCallback, useEffect, useRef, useState } from "react";
import { useT } from "../../lib/i18n";
import type { SessionTranscript } from "../../lib/agents/agentReader";
import type { ReaderLive } from "../../lib/agents/readerLive";
import { agentInputWrites } from "../../../shared/agentComposer";
import { writeAppInput } from "../../lib/terminal/terminalInput";
import { terminalFor } from "../../lib/terminal/terminalRegistry";
import { noteUserInput } from "../../stores/activity";
import { typePaneKeys } from "../../lib/agents/paneKeys";
import type { DockAgent } from "../../lib/agents/subagentDock";
import { bufferRows, viewSubagent } from "../../../mobile-web/src/terminal/subagentInput";
import { stopOpenCodeSubagents, type OpenCodeSubagentTarget } from "../../../mobile-web/src/terminal/openCodeSubagents";
import { queueFamily, type QueuePullDriver } from "../../../mobile-web/src/terminal/queuePull";
import { compactTokens, inWorkflow, openSubagentRunning, subagentAtWork, workingElapsed, workingModelName, type SubagentStep } from "../../../mobile-web/src/terminal/subagents";
import type { TranscriptEntry } from "../../../mobile-web/src/api";

/** How long a failed subagent stop's note stays under its Stop. */
const SUBAGENT_STOP_NOTE_MS = 8000;
/** After the session's stop, before the Subagents panel's keys: longer than
 * tmux's `escape-time`, as `queuePull`'s gap between OpenCode's Escs. */
const SUBAGENT_STOP_GAP_MS = 600;
const ENCODER = new TextEncoder();

/** What the chat says about its subagents: the open one's working row and bar,
 * the way back up, and the dock's pills. */
export function useReaderSubagentFacts({ entries, levelEntries, subagentPath, openStep, transcript, subTranscript, browsed, live, visible }: {
  /** The session's entries, the subagents of turns not read in before
   * them (`withAgentsBefore`). */
  entries: readonly TranscriptEntry[];
  /** The entries of the conversation on screen. */
  levelEntries: readonly TranscriptEntry[];
  subagentPath: readonly SubagentStep[];
  openStep: SubagentStep | undefined;
  transcript: SessionTranscript | null;
  /** The open subagent's conversation, once read. */
  subTranscript: SessionTranscript | null;
  browsed: boolean;
  live: ReaderLive;
  visible: boolean;
}) {
  const t = useT();
  /** The conversation the bar and the Main pill go back up to. */
  const backLabel = t("mobile.subagent.back", {
    name: subagentPath.length > 1 ? subagentPath[subagentPath.length - 2].task : t("mobile.subagent.main"),
  });
  /** The open subagent at work — it has not reported back, and the session
   * is at work or it runs in the background — and the model its own
   * conversation names. */
  const subagentWorking = openSubagentRunning(subagentPath, entries, !browsed && !!live.working);
  const subagentModel = workingModelName(subTranscript?.model);
  /** What the subagent's working row says beside its name, as the phone's
   * does: how long since it was spawned (its entry's stamp, else its own
   * first record's) and the tokens its newest request carried. */
  const subagentStart = openStep?.at ?? (subTranscript?.available && !subTranscript.truncated ? subTranscript.entries[0]?.at : undefined);
  const subagentTimed = subagentWorking && !!subagentStart;
  const [subagentNow, setSubagentNow] = useState(() => Date.now());
  // The elapsed time counts on by the second while the row is up.
  useEffect(() => {
    if (!subagentTimed || !visible) return;
    setSubagentNow(Date.now());
    const timer = window.setInterval(() => setSubagentNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [subagentTimed, visible]);
  const subagentTokens = compactTokens(subTranscript?.tokens);
  const subagentFacts = [
    workingElapsed(subagentStart, subagentNow),
    subagentTokens && t("terminal.reader.workingTokens", { count: subagentTokens }),
  ].filter(Boolean).join(" · ");
  /** The facts the open subagent's bar names: its model, how long it has
   * worked while it still does, and its newest request's tokens. */
  const subagentElapsed = subagentWorking ? workingElapsed(subagentStart, subagentNow) : undefined;
  const subagentBarFacts = [
    subagentModel,
    subagentElapsed && t("terminal.reader.subagentFactsWorking", { time: subagentElapsed }),
    subagentTokens && t("terminal.reader.workingTokens", { count: subagentTokens }),
  ].filter(Boolean).join(" · ");
  /** The bar's and the Main pill's name for the conversation one level up. */
  const parentStep = subagentPath.length > 1 ? subagentPath[subagentPath.length - 2] : undefined;
  const upName = parentStep ? parentStep.task || parentStep.role || t("terminal.reader.dockMain") : t("terminal.reader.dockMain");
  /** The dock's pills: the session's subagents; with a subagent open, its
   * siblings (the open one marked), at work by the session's own records as
   * its working row is; with a workflow run open, the run's agents. Background
   * ones stay pills at work after the session's own turn is over. None while
   * an earlier chat is read without a subagent of it open. */
  const sessionBusy = !browsed && !!live.working;
  const agentsOf = (list: readonly TranscriptEntry[], busy: boolean): DockAgent[] => list.flatMap((entry, index) => entry.kind === "agent" ? [{
    key: `${entry.subagent ?? ""}:${entry.at ?? ""}:${index}`,
    token: entry.subagent,
    role: entry.role,
    task: entry.text,
    ...(entry.cut ? { cut: true } : {}),
    at: entry.at,
    atWork: subagentAtWork(entry, busy),
    ...(entry.workflow ? { workflow: true } : {}),
    ...(entry.helper ? { helper: true } : {}),
    ...(entry.helper && entry.decision ? { waiting: true } : {}),
  }] : []);
  const dockAgents: DockAgent[] | null = !transcript?.available ? null
    : !openStep ? (browsed ? null : agentsOf(entries, sessionBusy))
      : openStep.workflow ? agentsOf(levelEntries, subagentWorking)
        : openStep.siblings.map((sibling, index) => ({
          key: `${sibling.token}:${index}`,
          token: sibling.token,
          role: sibling.role,
          task: sibling.task,
          at: sibling.at,
          // The sibling as its own step: none of the open one's flags.
          atWork: openSubagentRunning([...subagentPath.slice(0, -1), { ...sibling, siblings: openStep.siblings, scrollTop: openStep.scrollTop }], entries, sessionBusy),
          selected: sibling.token === openStep.token,
          ...(sibling.workflow ? { workflow: true } : {}),
          ...(sibling.helper ? { helper: true } : {}),
          ...(sibling.helper && sibling.decision ? { waiting: true } : {}),
        }));
  /** A workflow run's agents are labelled by phase: the run open, or one of
   * its agents. */
  const dockPhases = !!openStep && (openStep.workflow === true || parentStep?.workflow === true);
  return { backLabel, subagentWorking, subagentModel, subagentFacts, subagentBarFacts, upName, sessionBusy, dockAgents, dockPhases };
}

/** Stopping OpenCode's subagents, one or every one at work, with the session's
 * own Stop taking them along. */
export function useReaderSubagentStop({ entries, openStep, browsed, sessionBusy, tabFamily, paneDriver, pressEscape }: {
  entries: readonly TranscriptEntry[];
  openStep: SubagentStep | undefined;
  browsed: boolean;
  /** The session is at work. */
  sessionBusy: boolean;
  tabFamily: ReturnType<typeof queueFamily>;
  paneDriver: () => QueuePullDriver;
  /** The session's stop key. */
  pressEscape: () => Promise<void>;
}) {
  const t = useT();
  /** OpenCode runs its subagents in the background, past the session's turn
   * and out of its Esc's reach: each is stopped through the full TUI's own
   * Subagents panel (`openCodeSubagents.ts`). These are the ones at work. */
  const openCodeTab = tabFamily === "opencode";
  const subagentsAtWork: OpenCodeSubagentTarget[] = openCodeTab && !browsed
    ? entries.flatMap((entry) => entry.kind === "agent" && subagentAtWork(entry, sessionBusy)
      ? [{ role: entry.role, task: entry.text, cut: entry.cut }]
      : [])
    : [];
  /** A subagent stop under way, or one that failed (its note shown a while):
   * `open` for the open subagent's Stop, `all` for every one at work. */
  const [subagentStop, setSubagentStop] = useState<{ what: "open" | "all"; failed: boolean } | null>(null);
  useEffect(() => {
    if (!subagentStop?.failed) return;
    const timer = window.setTimeout(() => setSubagentStop(null), SUBAGENT_STOP_NOTE_MS);
    return () => window.clearTimeout(timer);
  }, [subagentStop]);
  const stopSubagents = useCallback((what: "open" | "all", targets: readonly OpenCodeSubagentTarget[], session: boolean) => {
    setSubagentStop({ what, failed: false });
    void (async () => {
      // The session's own turn first: its second Esc must be in before the
      // panel's keys, or tmux joins them into an Alt chord.
      if (session) {
        await pressEscape();
        await new Promise((resolve) => window.setTimeout(resolve, SUBAGENT_STOP_GAP_MS));
      }
      const results = targets.length > 0 ? await stopOpenCodeSubagents(paneDriver(), targets) : [];
      const failed = results.some((result) => result === "no_panel" || result === "not_stopped");
      setSubagentStop(failed ? { what, failed: true } : null);
    })().catch(() => setSubagentStop({ what, failed: true }));
  }, [paneDriver, pressEscape]);
  /** The open subagent as a stop names it: its own entry where the session
   * lists it (its task may be cut there), else its step. */
  const openSubagentTarget: OpenCodeSubagentTarget | null = openCodeTab && openStep ? (() => {
    const entry = entries.find((item) => item.kind === "agent" && item.subagent === openStep.token);
    return entry ? { role: entry.role, task: entry.text, cut: entry.cut } : { role: openStep.role, task: openStep.task };
  })() : null;
  const stopOpenSubagent = openSubagentTarget ? () => stopSubagents("open", [openSubagentTarget], false) : undefined;
  const stopAllSubagents = subagentsAtWork.length > 0 ? () => stopSubagents("all", subagentsAtWork, false) : undefined;
  /** The session's Stop: on OpenCode with subagents at work, those too. */
  const sessionStop = subagentsAtWork.length > 0 ? () => stopSubagents("all", subagentsAtWork, true) : pressEscape;
  const subagentStopping = !!subagentStop && !subagentStop.failed;
  const subagentStopNote = subagentStop?.failed ? (
    <small className="terminal-reader-stop-failed" role="alert" title={t("terminal.reader.subagentStopFailed")}>{t("terminal.reader.subagentStopFailed")}</small>
  ) : null;
  return { subagentsAtWork, stopOpenSubagent, stopAllSubagents, sessionStop, subagentStopping, subagentStopNote };
}

/** The terminal follows the chat onto the open subagent. */
export function useTerminalFollowsChat({ ptyId, shown, visible, claudeTab, openStep, subagentPath, browsed }: {
  ptyId: string;
  shown: boolean;
  visible: boolean;
  claudeTab: boolean;
  openStep: SubagentStep | undefined;
  subagentPath: readonly SubagentStep[];
  browsed: boolean;
}): void {
  // And the terminal follows the chat: switched from Chat to Terminal with a
  // subagent open, Claude's TUI is walked onto that subagent through its
  // agent list, so the terminal shows what the chat did. Only for the pane
  // the switch was made in (visible while the chat showed): the choice is per
  // CLI, and a hidden pane's terminal is not touched behind its back.
  const terminalTarget = claudeTab && openStep && !openStep.helper && !browsed && !inWorkflow(subagentPath)
    ? { task: openStep.task, role: openStep.role }
    : undefined;
  const terminalTargetRef = useRef(terminalTarget);
  terminalTargetRef.current = terminalTarget;
  const chatSeen = useRef({ shown, visible });
  useEffect(() => {
    const before = chatSeen.current;
    chatSeen.current = { shown, visible };
    const target = terminalTargetRef.current;
    if (shown || !before.shown || !before.visible || !target) return;
    void viewSubagent({
      rows: () => {
        const term = terminalFor(ptyId);
        return term ? bufferRows(term.buffer.active, term.rows) : [];
      },
      key: (key) => {
        noteUserInput(ptyId);
        return writeAppInput(ptyId, ENCODER.encode(key)).then(() => true, () => false);
      },
      command: (command) => typePaneKeys(ptyId, agentInputWrites(command)).then(() => true, () => false),
    }, target).catch(() => {});
  }, [shown, visible, ptyId]);
}
