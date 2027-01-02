import type { TabWorktree, TranscriptEntry } from "../api";

/** A subagent the Reader can open: the handle on its `agent` entry
 * (`getTranscript`'s `subagent`) and what that entry says about it. */
export interface SubagentRef {
  token: string;
  /** What it was sent to do, as its CLI titled it. */
  task: string;
  /** Its kind (`Explore`, a Codex role, an OpenCode agent). */
  role?: string;
  /** It had not reported back when its entry was read (`running`). */
  running?: boolean;
  /** It runs in the background (`background`). */
  background?: boolean;
  /** A Claude `Workflow` run: opening it lists its agents (`workflow`). */
  workflow?: boolean;
  /** A helper the tab asked for (`helper`): no tab, its own CLI, words only from the desktop. */
  helper?: boolean;
  /** A helper whose turn waits on the user's decision (`decision`). */
  decision?: boolean;
  /** When it was spawned: its entry's own stamp (`at`). */
  at?: string;
  /** The linked worktree it works in (`worktree`). */
  worktree?: TabWorktree;
}

/** One conversation the Reader has walked into from the stored session. */
export interface SubagentStep extends SubagentRef {
  /** The subagents of the conversation it was opened from, in order — what
   * the bar's ‹ › step through without going back up. */
  siblings: SubagentRef[];
  /** Where the conversation it was opened from was scrolled to, put back on
   * the way up. Negative: opened from outside it (the tab card's subagent
   * list), so the way up lands on its newest turn. */
  scrollTop: number;
}

/** A session's `entries` with the subagents only turns not read in sent off
 * (`agentsBefore`) before them: what every list of its subagents goes by,
 * never what the chat draws as turns. */
export function withAgentsBefore(entries: readonly TranscriptEntry[], agentsBefore: readonly TranscriptEntry[] | undefined): readonly TranscriptEntry[] {
  return agentsBefore?.length ? [...agentsBefore, ...entries] : entries;
}

/** The subagents in `entries` that can be opened, in order. An entry without
 * a handle is one its CLI has not yet said where it lives; it cannot be
 * stepped to. */
export function subagentsIn(entries: readonly TranscriptEntry[]): SubagentRef[] {
  return entries.flatMap((entry) => entry.kind === "agent" && entry.subagent
    ? [{ token: entry.subagent, task: entry.text, role: entry.role, ...(entry.running ? { running: true } : {}), ...(entry.background ? { background: true } : {}), ...(entry.workflow ? { workflow: true } : {}), ...(entry.helper ? { helper: true } : {}), ...(entry.helper && entry.decision ? { decision: true } : {}), ...(entry.at ? { at: entry.at } : {}), ...(entry.worktree ? { worktree: entry.worktree } : {}) }]
    : []);
}

/** Whether the open conversation of `path` is a workflow run or inside one:
 * an agent of a workflow is not in Claude's own agent list, so nothing typed
 * in either reaches it. */
export function inWorkflow(path: readonly SubagentStep[]): boolean {
  return path.some((step) => step.workflow === true);
}

/** Whether a subagent the session's entry describes is at work: it has not
 * reported back, and — one the session waits on — the session is at work
 * (`sessionBusy`): a session that died mid-turn never records the result. A
 * background one works on after the session's turn is over, until its task
 * notification says it is done. */
export function subagentAtWork(ref: Pick<SubagentRef, "running" | "background">, sessionBusy: boolean): boolean {
  return ref.running === true && (sessionBusy || ref.background === true);
}

/** A subagent list split into its Running and Finished groups, each in the
 * list's own order: running are the ones at work ([`subagentAtWork`]); the
 * rest have reported back or will not (the session died mid-turn). */
export function splitByWork<T extends Pick<SubagentRef, "running" | "background">>(list: readonly T[], sessionBusy: boolean): { running: T[]; finished: T[] } {
  const running: T[] = [];
  const finished: T[] = [];
  for (const item of list) (subagentAtWork(item, sessionBusy) ? running : finished).push(item);
  return { running, finished };
}

/** Whether the open subagent of `path` is still at work, by the session's
 * own `entries`, read live: its outermost subagent is at work
 * ([`subagentAtWork`]), and — one nested inside it, whose parent conversation
 * is not read again — had not reported back when it was opened. A subagent
 * that finished stays finished. */
export function openSubagentRunning(path: readonly SubagentStep[], entries: readonly TranscriptEntry[], sessionBusy: boolean): boolean {
  const outer = path[0];
  const open = path[path.length - 1];
  if (!outer || !open) return false;
  const outerRunning = entries.some((entry) => entry.kind === "agent" && entry.subagent === outer.token && subagentAtWork(entry, sessionBusy));
  return outerRunning && (path.length === 1 || open.running === true);
}

/** The name a working row gives the model a transcript names: a Claude id by
 * its family, as the session's own row says it (`claude-haiku-4-5-20251001`
 * → `Haiku`), a Gemini id by its first word as the row says a screen's
 * `Gemini 3.8 Flash` (`gemini-3.8-flash-high` → `Gemini`, Antigravity's
 * store); any other id as it is (`gpt-5-codex`). */
export function workingModelName(model: string | undefined): string | undefined {
  const id = model?.trim();
  if (!id) return undefined;
  if (/^gemini-\d/.test(id)) return "Gemini";
  const family = /^claude-([a-z]+)-\d/.exec(id)?.[1];
  return family ? `${family[0].toUpperCase()}${family.slice(1)}` : id;
}

/** How long a subagent has worked, as Claude's own spinner says it: `45s`,
 * `1m 5s`, `1h 2m`. Nothing for a start not known, or not yet passed. */
export function workingElapsed(since: string | undefined, now: number): string | undefined {
  const start = since ? Date.parse(since) : NaN;
  if (!Number.isFinite(start) || now < start) return undefined;
  const seconds = Math.floor((now - start) / 1000);
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`;
}

/** A token count as a spinner prints it: `950`, `12.3k`, `1.2M`. */
export function compactTokens(count: number | undefined): string | undefined {
  if (count === undefined || !Number.isFinite(count) || count <= 0) return undefined;
  if (count < 1000) return `${Math.round(count)}`;
  if (count < 1_000_000) return `${(count / 1000).toFixed(1).replace(/\.0$/u, "")}k`;
  return `${(count / 1_000_000).toFixed(1).replace(/\.0$/u, "")}M`;
}

/** `path` with `ref` opened from the conversation that holds `entries`,
 * scrolled to `scrollTop` — stamped with when its entry there says it was
 * spawned, which the working row counts from. */
export function openSubagent(path: readonly SubagentStep[], ref: SubagentRef, entries: readonly TranscriptEntry[], scrollTop: number): SubagentStep[] {
  const siblings = subagentsIn(entries);
  const at = ref.at ?? siblings.find((sibling) => sibling.token === ref.token)?.at;
  return [...path, { ...ref, ...(at ? { at } : {}), siblings, scrollTop }];
}

/** Where the open subagent stands among its siblings: 0-based, and how many. */
export function siblingPosition(step: SubagentStep): { index: number; count: number } {
  return { index: step.siblings.findIndex((sibling) => sibling.token === step.token), count: step.siblings.length };
}

/** `path` with its open subagent swapped for the sibling `delta` away, or
 * `path` itself when there is none that far. Going back up still returns to
 * where the parent conversation was. */
export function stepSibling(path: readonly SubagentStep[], delta: number): readonly SubagentStep[] {
  const step = path[path.length - 1];
  if (!step) return path;
  const next = step.siblings[siblingPosition(step).index + delta];
  if (!next || siblingPosition(step).index < 0) return path;
  // The sibling as it is: nothing of the one stepped away from (its spawn
  // time, that it ran or was a workflow run) but where the way up lands.
  return [...path.slice(0, -1), { ...next, siblings: step.siblings, scrollTop: step.scrollTop }];
}
