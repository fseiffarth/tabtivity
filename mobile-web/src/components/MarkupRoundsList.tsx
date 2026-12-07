import { useT, type TranslationKey } from "../../../src/lib/i18n";
import { isUntested } from "../../../src/lib/untested";
import type { SentRound } from "../markup/layer";
import { canUndoPast, pastRoundState, type PastRound, type Round } from "../markup/submitState";

/** How many marks the log holds for round `logId`, or `null` once it no longer
 * does (the log keeps the newest rounds only). */
export function loggedMarks(log: readonly SentRound[] | undefined, logId: string | null): number | null {
  const entry = logId ? log?.find((round) => round.id === logId) : undefined;
  if (!entry) return null;
  return Object.values(entry.pages).reduce((sum, marks) => sum + marks.length, 0);
}

/** The numbers (ascending) of the rounds whose log ids `logIds` are: the live
 * round is number `current`, the earlier rounds count down from there. Ids no
 * row knows are left out. */
export function roundNumbers(logIds: readonly string[], past: readonly PastRound[], live: Round | null, current: number): number[] {
  const numbers: number[] = [];
  for (const id of logIds) {
    if (live?.logId === id || live?.undo?.logId === id) numbers.push(current);
    else {
      const at = past.findIndex((row) => row.logId === id);
      if (at >= 0) numbers.push(current - 1 - at);
    }
  }
  return [...new Set(numbers)].sort((a, b) => a - b);
}

/**
 * The earlier rounds of this file (`docs/markup_usability_plan.md` Step 4),
 * newest first, under the live round in the Agent sheet: "Round n", its marks
 * (from the log), how it ended, and its own Undo — offered only when no newer
 * round still holds one and the agent is not at work; otherwise the line under
 * the row names the round to undo first.
 */
export function RoundsList({ past, live, current, log, disabled, onUndo }: {
  past: readonly PastRound[];
  live: Round | null;
  /** The live round's number (`layer.sent.rounds`). */
  current: number;
  log: readonly SentRound[] | undefined;
  /** Another undo or a Submit is going on, or the phone is offline. */
  disabled: boolean;
  onUndo: (row: PastRound) => void;
}) {
  const t = useT();
  if (!past.length) return null;
  return <div className="markup-rounds" role="group" aria-label={t("markupRounds.title")}>
    <h3 className="markup-rounds-title">{t("markupRounds.title")}{isUntested("mobile.markup.roundsList") && <span className="untested">{t("mobile.outbox.untested")}</span>}</h3>
    {past.map((row, index) => {
      const n = current - 1 - index;
      const marks = loggedMarks(log, row.logId);
      const state = pastRoundState(row);
      const ready = row.undo?.state === "ready";
      const allowed = canUndoPast(past, live, index);
      // The round to undo first: the live one if it holds an undo, else the
      // newest earlier one in the way.
      const newer = past.findIndex((other, at) => at < index && other.undo?.state === "ready");
      const first = live?.undo?.state === "ready" ? current : newer >= 0 ? current - 1 - newer : null;
      const name = t("markupRounds.row", { n });
      return <div key={`${row.logId ?? "round"}:${row.sentAt}`} className="markup-rounds-row">
        <span className="markup-rounds-name">{name}</span>
        <span className="markup-rounds-meta">
          {marks !== null && `${t(marks === 1 ? "markupRounds.marksOne" : "markupRounds.marks", { count: marks })} · `}
          {state === "joined" ? t("markupRounds.joined", { n: n + 1 }) : t(`markupRounds.${state}` as TranslationKey)}
        </span>
        {ready && <button className="outbox-action" disabled={!allowed || disabled} onClick={() => onUndo(row)}
          aria-label={`${t("mobile.markup.undoRound")}: ${name}`}>{t("mobile.markup.undoRound")}</button>}
        {ready && !allowed && first !== null && <p className="markup-rounds-note">{t("markupRounds.undoFirst", { n: first })}</p>}
      </div>;
    })}
  </div>;
}
