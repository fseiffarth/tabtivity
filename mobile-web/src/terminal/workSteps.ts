import { stepText, type TranscriptTurn, type TurnStep } from "./transcriptTurns";

/**
 * A local-model turn's work as one block (`docs/opencode_work_block_plan.md`):
 * everything between a prompt and the turn's final answer — its tool calls
 * (`step` turns), its reasoning (`thinking`) and the words it wrote between
 * calls — drawn as one card with a summary header, in the desktop Reader and
 * the phone's Chat alike. Grouped at render time over the flat turns, so every
 * other reader of the turns (links, search, read-aloud) still sees each answer
 * as an answer.
 */

/** What kind of work a tool does, for its icon, its verb and folding. */
export type StepKind = "read" | "search" | "shell" | "edit" | "web" | "todo" | "ask" | "other";

const KINDS: Record<string, StepKind> = {
  read: "read", view: "read", list: "read", ls: "read",
  grep: "search", glob: "search", codesearch: "search", find: "search", search: "search",
  bash: "shell", shell: "shell", execute: "shell",
  edit: "edit", write: "edit", patch: "edit", multiedit: "edit", apply_patch: "edit",
  webfetch: "web", fetch: "web", websearch: "web", web_web_search: "web",
  todowrite: "todo", todoread: "todo",
  question: "ask",
};

/** The kind of `tool`, as OpenCode names it (`read`, `grep`, `bash`). */
export function stepKind(tool: string): StepKind {
  return KINDS[tool.toLowerCase()] ?? "other";
}

/** Kinds whose back-to-back calls fold into one row (`Read 3 files`); an
 * edit or a shell call stands alone, since each has its own result. */
const FOLDS: ReadonlySet<StepKind> = new Set(["read", "search", "web"]);

/** One row of the block. */
export type WorkItem =
  /** One call, or back-to-back calls of one folding kind (`steps.length > 1`).
   * `thought`: the reasoning that came straight before it, opened from the
   * row rather than drawn as a row of its own (a turn alternates the two). */
  | { kind: "calls"; key: string; stepKind: StepKind; steps: readonly TurnStep[]; thought?: Thought }
  /** The model's reasoning no call follows, folded. */
  | { kind: "thinking"; key: string; text: string; cut: boolean }
  /** Words the agent wrote between calls. */
  | { kind: "text"; key: string; text: string; cut: boolean }
  /** Earlier calls of a long run the read left out (`StepFacts.dropped`). */
  | { kind: "dropped"; key: string; count: number };

/** Reasoning carried by the call row it led to. */
export interface Thought { text: string; cut: boolean }

/** The block's header. */
export interface WorkSummary {
  /** Tool calls, the left-out ones counted. */
  calls: number;
  failed: number;
  /** Distinct files edited, and the lines added and removed over them. */
  files: number;
  added: number;
  removed: number;
  /** When its first turn began and its last call ended (epoch ms). */
  startedAt?: number;
  endedAt?: number;
  /** The call at work, if one is. */
  running: TurnStep | null;
  /** The last shell call, whose exit the folded header names. */
  lastShell: TurnStep | null;
}

export interface WorkBlock {
  /** Stable while the turn works: the prompt it answers and its place after
   * it — never a call's key, which moves as a long run's oldest are left out. */
  key: string;
  /** The turns it stands for, by index (inclusive). */
  first: number;
  last: number;
  items: readonly WorkItem[];
  summary: WorkSummary;
  /** The answers after it that stayed bubbles: the final answer's words. */
  answers: readonly string[];
}

/** May sit inside a block: a step run, reasoning, or a plain answer. */
function joins(turn: TranscriptTurn): boolean {
  return turn.kind === "step" || turn.kind === "thinking"
    || (turn.kind === "answer" && !turn.plan && !turn.questions && !turn.asking && !turn.command && turn.pending === undefined);
}

/**
 * The work blocks of `turns`: each unbroken stretch of step runs, reasoning
 * and plain answers that holds at least one tool call, from its start to its
 * last call or reasoning. Answers after that stay bubbles — the final answer.
 * A prompt, a subagent, an interruption or a question ends a stretch, and so
 * does an answer its turn ended with (`ended`): a background job that wakes
 * the agent starts new work with no prompt, which must not fold that answer.
 */
export function workBlocks(turns: readonly TranscriptTurn[]): WorkBlock[] {
  const blocks: WorkBlock[] = [];
  let anchor = "start";
  let count = 0;
  let from = -1;
  const close = (end: number) => {
    if (from < 0) return;
    let last = -1;
    for (let at = end; at >= from; at -= 1) {
      if (turns[at].kind === "step" || turns[at].kind === "thinking") { last = at; break; }
    }
    const span = last >= 0 ? turns.slice(from, last + 1) : [];
    if (span.some((turn) => turn.kind === "step" && turn.steps?.length)) {
      blocks.push({ key: `work:${anchor}#${count}`, first: from, last, items: workItems(span), summary: workSummary(span), answers: turns.slice(last + 1, end + 1).map((turn) => turn.text) });
      count += 1;
    }
    from = -1;
  };
  turns.forEach((turn, index) => {
    if (joins(turn)) {
      if (from < 0) from = index;
      if (turn.ended) close(index);
      return;
    }
    close(index - 1);
    if (turn.kind === "prompt" && turn.pending === undefined) {
      anchor = turn.key;
      count = 0;
    }
  });
  close(turns.length - 1);
  return blocks;
}

/** The files to preview under a block, so that folding it hides no picture:
 * one list per text that names any (`leavesOf`, one answer's previews), in
 * order. A file named again (`keyOf`) shows once, at its last mention, and not
 * at all when a final answer after the block shows it. */
export function blockPreviews(block: WorkBlock, leavesOf: (text: string) => readonly string[], keyOf: (leaf: string) => string = (leaf) => leaf): { key: string; leaves: string[] }[] {
  const seen = new Set(block.answers.flatMap((text) => leavesOf(text).map(keyOf)));
  const out: { key: string; leaves: string[] }[] = [];
  for (const item of [...block.items].reverse()) {
    if (item.kind !== "text") continue;
    const leaves = leavesOf(item.text).filter((leaf) => !seen.has(keyOf(leaf)));
    if (leaves.length === 0) continue;
    for (const leaf of leaves) seen.add(keyOf(leaf));
    out.unshift({ key: item.key, leaves });
  }
  return out;
}

/** A call's own key: its stamp and tool, which stay put as the run grows. */
function callKey(turn: TranscriptTurn, step: TurnStep, index: number): string {
  return `${turn.key}/${step.at ?? index}:${step.tool}`;
}

function workItems(span: readonly TranscriptTurn[]): WorkItem[] {
  return attachThoughts(callItems(span));
}

/** Reasoning straight before a call row goes onto that row (`thought`);
 * back-to-back reasoning joins first. Reasoning before words or at the end
 * keeps its own row. */
function attachThoughts(items: WorkItem[]): WorkItem[] {
  const out: WorkItem[] = [];
  // Cast, not an annotation: tsc 7 keeps the `= null` narrowing through the
  // loop and reads `held` as `never` inside the spread.
  let held = null as Extract<WorkItem, { kind: "thinking" }> | null;
  for (const item of items) {
    if (item.kind === "thinking") {
      held = held ? { ...held, text: `${held.text}\n\n${item.text}`, cut: held.cut || item.cut } : item;
      continue;
    }
    if (held && item.kind === "calls") {
      out.push({ ...item, thought: { text: held.text, cut: held.cut } });
      held = null;
      continue;
    }
    if (held) out.push(held);
    held = null;
    out.push(item);
  }
  if (held) out.push(held);
  return out;
}

function callItems(span: readonly TranscriptTurn[]): WorkItem[] {
  const items: WorkItem[] = [];
  const seen = new Map<string, number>();
  const unique = (key: string) => {
    const n = seen.get(key) ?? 0;
    seen.set(key, n + 1);
    return n === 0 ? key : `${key}~${n}`;
  };
  for (const turn of span) {
    if (turn.kind === "thinking") { items.push({ kind: "thinking", key: turn.key, text: turn.text, cut: turn.cut }); continue; }
    if (turn.kind === "answer") { items.push({ kind: "text", key: turn.key, text: turn.text, cut: turn.cut }); continue; }
    const steps = turn.steps ?? [];
    const dropped = steps[0]?.facts?.dropped;
    if (dropped) items.push({ kind: "dropped", key: `${turn.key}/dropped`, count: dropped });
    let group: { key: string; stepKind: StepKind; steps: TurnStep[] } | null = null;
    steps.forEach((step, index) => {
      const kind = stepKind(step.tool);
      const folds = FOLDS.has(kind) && !step.running && !step.error;
      if (group && folds && group.stepKind === kind) {
        group.steps.push(step);
        return;
      }
      group = { key: unique(callKey(turn, step, index)), stepKind: kind, steps: [step] };
      items.push({ kind: "calls", ...group });
      if (!folds) group = null;
    });
  }
  return items;
}

function workSummary(span: readonly TranscriptTurn[]): WorkSummary {
  const steps = span.flatMap((turn) => turn.steps ?? []);
  const files = new Set<string>();
  let added = 0;
  let removed = 0;
  let dropped = 0;
  let endedAt: number | undefined;
  let lastShell: TurnStep | null = null;
  for (const step of steps) {
    dropped += step.facts?.dropped ?? 0;
    const kind = stepKind(step.tool);
    if (kind === "edit" && !step.error && !step.running) {
      files.add(step.text);
      added += step.facts?.added ?? 0;
      removed += step.facts?.removed ?? 0;
    }
    if (kind === "shell") lastShell = step;
    const at = step.at ? Date.parse(step.at) : NaN;
    if (Number.isFinite(at)) endedAt = Math.max(endedAt ?? 0, at + (step.facts?.ms ?? 0));
  }
  for (const turn of span) {
    const at = turn.stamp ? Date.parse(turn.stamp) : NaN;
    if (Number.isFinite(at)) endedAt = Math.max(endedAt ?? 0, at);
  }
  const first = span[0]?.stamp ? Date.parse(span[0].stamp) : NaN;
  return {
    calls: steps.length + dropped,
    failed: steps.filter((step) => step.error).length,
    files: files.size,
    added,
    removed,
    ...(Number.isFinite(first) ? { startedAt: first } : {}),
    ...(endedAt !== undefined ? { endedAt } : {}),
    running: [...steps].reverse().find((step) => step.running) ?? null,
    lastShell,
  };
}

/** A file the conversation's edits changed: its finished edits counted, and
 * the lines they added and removed. */
export interface EditedFile {
  path: string;
  edits: number;
  added: number;
  removed: number;
  /** Its first finished edit in these turns made it a new file. */
  created?: true;
}

/** The files the turns' finished edits changed, the last one edited first:
 * what the desktop overview's Diffs lists. Failed and running edits are left
 * out, as the work block's Diff button leaves them. */
export function editedFiles(turns: readonly TranscriptTurn[]): EditedFile[] {
  const files = new Map<string, EditedFile>();
  for (const turn of turns) {
    for (const step of turn.steps ?? []) {
      const path = stepText(step);
      if (!path || step.error || step.running || stepKind(step.tool) !== "edit") continue;
      const was = files.get(path);
      files.delete(path);
      files.set(path, {
        path,
        edits: (was?.edits ?? 0) + 1,
        added: (was?.added ?? 0) + (step.facts?.added ?? 0),
        removed: (was?.removed ?? 0) + (step.facts?.removed ?? 0),
        ...((was ? was.created : step.facts?.created) ? { created: true as const } : {}),
      });
    }
  }
  return [...files.values()].reverse();
}

/** A tool call the desktop overview lists under Actions: `block` is the key
 * of the work block that draws it, where one does. */
export interface ToolAction {
  key: string;
  block?: string;
  step: TurnStep;
}

/** Tools that only look something up: no action of the chat's. */
const LOOKUP = /^(?:toolsearch|tab_get_info)$|_(?:list|status|read|inbox|files|search|topics|runs?|alerts)$/;

/** What the turns did beyond reading, searching, running and editing (the
 * Files list and the shell lines show those): messages to other tabs, a new
 * tab name, a push, any other tool that acts, oldest first. Look-ups and
 * running calls are left out. */
export function toolActions(turns: readonly TranscriptTurn[], blocks: readonly WorkBlock[]): ToolAction[] {
  const actions: ToolAction[] = [];
  let at = 0;
  turns.forEach((turn, index) => {
    while (at < blocks.length && blocks[at].last < index) at += 1;
    const block = blocks[at] && blocks[at].first <= index ? blocks[at].key : undefined;
    (turn.steps ?? []).forEach((step, n) => {
      if (step.running || stepKind(step.tool) !== "other" || LOOKUP.test(step.tool.toLowerCase())) return;
      actions.push({ key: `${turn.key}:${n}`, block, step });
    });
  });
  return actions;
}

/** The block each turn index starts, and the indexes a block covers past its
 * first: what a chat skips while it maps its turns. */
export function blockIndex(blocks: readonly WorkBlock[]): { starts: ReadonlyMap<number, WorkBlock>; inside: ReadonlySet<number> } {
  const starts = new Map<number, WorkBlock>();
  const inside = new Set<number>();
  for (const block of blocks) {
    starts.set(block.first, block);
    for (let at = block.first + 1; at <= block.last; at += 1) inside.add(at);
  }
  return { starts, inside };
}

/** Whether a block is still at work: the agent works and nothing after the
 * block but answers its turn goes on from and prompts it has not taken yet. */
export function blockLive(block: WorkBlock, turns: readonly TranscriptTurn[], working: boolean): boolean {
  if (!working) return false;
  return turns.slice(block.last + 1).every((turn) => (turn.kind === "answer" && !turn.ended) || turn.kind === "thinking" || (turn.kind === "prompt" && turn.pending !== undefined));
}

/** What a row says after its verb: a folded run's subjects (the first two
 * and how many more), else the call's own subject — nothing when it named
 * nothing but its tool. */
export function callSubject(steps: readonly TurnStep[]): { text: string; more: number } {
  const named = steps.map((step) => (step.text === step.tool ? "" : step.text)).filter(Boolean);
  if (steps.length <= 1) return { text: named[0] ?? "", more: 0 };
  return { text: named.slice(0, 2).join(", "), more: Math.max(0, named.length - 2) };
}

/** A duration as the rows show it: `850ms`, `3.2s`, `1m 05s`. */
export function stepDuration(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return "";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`;
  const seconds = Math.round(ms / 1000);
  return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
}

/** Whether a row has detail to open: an output, hits or an error, a
 * command, a whole output to read, a folded run's own calls, or the
 * reasoning that led to it. */
export function hasDetail(item: Extract<WorkItem, { kind: "calls" }>): boolean {
  return item.steps.length > 1 || !!item.thought || item.steps.some((step) => !!step.facts?.detail || !!step.facts?.command || !!step.facts?.full);
}
