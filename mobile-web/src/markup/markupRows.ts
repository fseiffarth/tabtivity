/**
 * What the phone's lists of markup objects say (`docs/markup_objects_plan.md`
 * §6.1): which section a row sits in, its status line (at most two facts, the
 * most urgent first), the tab its newest round went to, and which markup is
 * next to look at. Pure: no React, no API — `MarkupsSheet`, the Project
 * screen's strip, the drawer's badge and the view's Next chip all read these.
 */
import { markupAttention, needsYou, newestRound, sortMarkups, type MarkupAttention, type MarkupSummary, type MarkupSummaryRound, type RoundTabState } from "./object";

/** The sheet's sections, in their order. */
export type MarkupSection = "needs" | "agent" | "drafts" | "sent";
export const SECTION_ORDER: readonly MarkupSection[] = ["needs", "agent", "drafts", "sent"];

/** The section a row's attention puts it in: a question or ticks wait →
 * Needs you; a round is out and its tab works → With an agent; only unsent
 * marks → Drafts; sent and nothing new (or the file gone) → Sent. */
export function sectionOf(attention: MarkupAttention): MarkupSection {
  if (attention === "asks" || attention === "ticked") return "needs";
  if (attention === "working") return "agent";
  if (attention === "unsent") return "drafts";
  return "sent";
}

/** An agent tab as the rows need it: its public id, its name, its agent and
 * what it is doing (`TabRow`). */
export type MarkupTab = { id: string; label: string; kind?: string; agent_label?: string; agent_status?: string };

/** Whether a round's tab works on it now, from the project's tabs: working,
 * waiting on a dialog of its own (`question`), or idle (done, interrupted,
 * closed, or a round with no tab). */
export function tabStateOf(tabs: readonly MarkupTab[]): RoundTabState {
  return (round: MarkupSummaryRound) => {
    const tab = round.tab ? tabs.find((one) => one.id === round.tab) : undefined;
    if (tab?.agent_status === "working") return "working";
    if (tab?.agent_status === "question") return "question";
    return "idle";
  };
}

/** One fact of a row's status line. */
export type MarkupFact =
  | { key: "questions"; count: number }
  | { key: "done"; count: number }
  | { key: "working"; agent: string | null }
  | { key: "marks"; count: number }
  | { key: "unsent"; count: number }
  | { key: "sent"; count: number }
  | { key: "ago"; updated: string }
  | { key: "missing" };

/** The tab the newest round of `summary` went to, while that tab is listed. */
export function roundTab<T extends MarkupTab>(summary: MarkupSummary<unknown>, tabs: readonly T[]): T | null {
  const round = newestRound(summary.rounds);
  return round?.tab ? tabs.find((tab) => tab.id === round.tab) ?? null : null;
}

/** The working tab's agent, by its name (`Claude`): the agent's label, else
 * the tab's own. */
function agentOf(tab: MarkupTab | null): string | null {
  return tab ? tab.agent_label?.trim() || tab.label.trim() || null : null;
}

/**
 * A row's status line: at most two facts, the most urgent first. Needs you:
 * the questions, then the marks done; With an agent: who works, then how many
 * marks went (or, none sent yet, how many wait); Drafts: the unsent marks; Sent: the marks sent and how long
 * ago. A file that is gone says so first.
 */
export function markupFacts(summary: MarkupSummary<unknown>, attention: MarkupAttention, tabs: readonly MarkupTab[] = []): MarkupFact[] {
  const facts: MarkupFact[] = [];
  switch (sectionOf(attention)) {
    case "needs":
      if (summary.asks > 0) facts.push({ key: "questions", count: summary.asks });
      if (summary.ticked > 0) facts.push({ key: "done", count: summary.ticked });
      break;
    case "agent": {
      const working = summary.rounds.filter((round) => round.state === "out");
      const tab = roundTab({ ...summary, rounds: working }, tabs);
      facts.push({ key: "working", agent: agentOf(tab) });
      if (summary.sent > 0) facts.push({ key: "marks", count: summary.sent });
      else if (summary.unsent > 0) facts.push({ key: "unsent", count: summary.unsent });
      break;
    }
    case "drafts":
      facts.push({ key: "unsent", count: summary.unsent });
      break;
    case "sent":
      if (summary.sent > 0) facts.push({ key: "sent", count: summary.sent });
      if (summary.updated) facts.push({ key: "ago", updated: summary.updated });
      break;
  }
  if (summary.missing) facts.unshift({ key: "missing" });
  return facts.slice(0, 2);
}

/** The rows in sections, each section in attention order then newest first;
 * a section without rows is left out. */
export function markupSections<T extends MarkupSummary<unknown>>(summaries: readonly T[], tabState?: RoundTabState): { section: MarkupSection; rows: T[] }[] {
  const sorted = sortMarkups(summaries, tabState);
  return SECTION_ORDER.flatMap((section) => {
    const rows = sorted.filter((row) => sectionOf(markupAttention(row, tabState)) === section);
    return rows.length ? [{ section, rows }] : [];
  });
}

/** How many markups wait on the reader (a question, ticks to approve). */
export function needsYouCount(summaries: readonly MarkupSummary<unknown>[]): number {
  return summaries.filter(needsYou).length;
}

/** The markup to go to after `currentId`: the first that waits on the reader,
 * in the list's order, other than the one shown. Null when none does. */
export function nextMarkup<T extends MarkupSummary<unknown>>(summaries: readonly T[], currentId: string | null, tabState?: RoundTabState): T | null {
  return sortMarkups(summaries, tabState).find((row) => row.id !== currentId && needsYou(row)) ?? null;
}

/** The rows a tab's chat bar is about: markups whose rounds went to it and
 * that are not settled — a round still out to it, or a question or ticks
 * waiting on the reader. */
export function markupsOfTab<T extends MarkupSummary<unknown>>(summaries: readonly T[], tabId: string): T[] {
  return summaries.filter((row) => {
    const mine = row.rounds.filter((round) => round.tab === tabId);
    return mine.length > 0 && (mine.some((round) => round.state === "out") || needsYou(row));
  });
}
