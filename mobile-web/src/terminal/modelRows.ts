import type { SelectStep } from "./selectPrompt";

/** One row a CLI's own model picker drew, as remembered for its installed
 * build (`services::model_rows`): what a model sheet lists while the session
 * is still drawing its picker. */
export interface ModelRow {
  label: string;
  description?: string;
  number?: number;
  /** The picker would not take it (`SelectOption.unavailable`). */
  unavailable?: boolean;
}

/** A picker's rows and the heading it drew above them. */
export interface ModelRows {
  title?: string;
  rows: ModelRow[];
}

/** The marks a picker draws on the session's current model (`Opus ✔`): the
 * remembered rows are compared without them, since the current model moves. */
function plainLabel(label: string): string {
  return label.replace(/\s*[✔✓]\s*$/u, "").trim();
}

/** What to remember off a live model step, current-model marks dropped. Only
 * the rows above an expander (Claude Code's `More models`, 2.1.321): the
 * picker opens folded, so a remembered row under it would be a tap the live
 * list cannot answer, and the expander itself has no number to store. */
export function modelRowsOf(step: SelectStep): ModelRows {
  const fold = step.options.findIndex((option) => option.expander);
  return {
    ...(step.title ? { title: step.title } : {}),
    rows: (fold < 0 ? step.options : step.options.slice(0, fold)).map((option) => ({
      label: plainLabel(option.label),
      ...(option.description ? { description: option.description } : {}),
      number: option.number,
      ...(option.unavailable ? { unavailable: true } : {}),
    })),
  };
}

/** Whether `a` and `b` would be remembered alike. */
export function sameModelRows(a: SelectStep, b: SelectStep): boolean {
  const [x, y] = [modelRowsOf(a), modelRowsOf(b)];
  return x.title === y.title && x.rows.length === y.rows.length && x.rows.every((row, at) => row.label === y.rows[at].label
    && row.description === y.rows[at].description && row.number === y.rows[at].number
    && !row.unavailable === !y.rows[at].unavailable);
}

/** The remembered rows as a step a sheet lists, numbered as the picker
 * printed them; null for anything else the bridge or the store answered. */
export function modelRowsStep(remembered: ModelRows | null | undefined): SelectStep | null {
  const rows = remembered && Array.isArray(remembered.rows) ? remembered.rows.filter((row) => typeof row?.label === "string") : [];
  if (rows.length === 0) return null;
  return {
    ...(typeof remembered?.title === "string" ? { title: remembered.title } : {}),
    options: rows.map((row, index) => ({
      index,
      number: row.number ?? index + 1,
      label: row.label,
      ...(row.description ? { description: row.description } : {}),
      ...(row.unavailable ? { unavailable: true as const } : {}),
    })),
  };
}

/** A label or note as words: marks, a trailing `(current)`/`(default)`,
 * case and punctuation dropped — OpenCode's own listing names a row by its id
 * (`claude-sonnet-4-5`), its picker by its name (`Claude Sonnet 4.5`). */
function matchKey(text: string): string {
  return plainLabel(text).replace(/\s*\((?:current|default)\)$/iu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

/** The row of the live `step` a tap on remembered `row` answers: the one with
 * the same label, else the one with the same words (`matchKey`); where several
 * share them (one model under several providers), the one whose note names the
 * row's. None when the live picker does not draw it — a row it dropped, or one
 * outside a windowed picker's slice — or cannot tell which: the tap is then
 * left to the user to make again in the live list. */
export function liveModelPick(step: SelectStep, row: Pick<ModelRow, "label" | "description">): number | null {
  const wanted = plainLabel(row.label);
  const exact = step.options.filter((option) => plainLabel(option.label) === wanted);
  if (exact.length === 1) return exact[0].index;
  const key = matchKey(row.label);
  const alike = exact.length > 0 ? exact : key ? step.options.filter((option) => matchKey(option.label) === key) : [];
  if (alike.length === 1) return alike[0].index;
  const note = row.description ? matchKey(row.description) : "";
  const named = note ? alike.filter((option) => ` ${matchKey(option.description ?? "")} `.includes(` ${note} `)) : [];
  if (named.length === 1) return named[0].index;
  // Several rows alike and nothing to tell them apart: the first, as an exact
  // label always answered; a words-only match is never guessed.
  return exact.length > 0 && !note ? exact[0].index : null;
}

/** A CLI's model list as it prints it outside a session
 * (`services::model_catalog`, `model_catalog`). */
export interface ModelCatalog {
  fetched: number;
  title?: string;
  rows: ModelRow[];
  /** Each model's reasoning levels (Codex): `id` as the status line prints
   * the model, `label` as the picker does. */
  efforts?: { id: string; label: string; levels: { label: string; description?: string }[] }[];
}

/** The reasoning levels `catalog` keeps for `model` (a slug or a picker
 * label), as the step Codex titles them with. */
export function catalogEffortStep(catalog: ModelCatalog | null | undefined, model: string | undefined): SelectStep | null {
  const key = model ? matchKey(model) : "";
  if (!key || !Array.isArray(catalog?.efforts)) return null;
  const entry = catalog.efforts.find((item) => matchKey(item.id) === key || matchKey(item.label) === key);
  const levels = entry?.levels.filter((level) => typeof level?.label === "string") ?? [];
  if (!entry || levels.length === 0) return null;
  return {
    title: `Select Reasoning Level for ${entry.label}`,
    options: levels.map((level, index) => ({ index, number: index + 1, label: level.label, ...(level.description ? { description: level.description } : {}) })),
  };
}

/** The options a model sheet's search field keeps: every word of `query`
 * found in the option's label or note, case and punctuation aside (`sonnet 4.5`
 * finds `claude-sonnet-4-5` and `Claude Sonnet 4.5`). A blank query keeps all. */
export function filterModelOptions<T extends { label: string; description?: string }>(options: readonly T[], query: string): T[] {
  const words = matchKey(query).split(" ").filter(Boolean);
  if (words.length === 0) return [...options];
  return options.filter((option) => {
    const text = ` ${matchKey(`${option.label} ${option.description ?? ""}`)} `;
    return words.every((word) => text.includes(word));
  });
}
