/**
 * Reads the status area an agent TUI draws *below its input box* — the line
 * Claude Code and Codex use for the working directory, git branch, model, mode
 * and remaining context — so the phone composer can show the same facts as
 * chips (the shape of the official Claude Code mobile composer: ＋ · model ·
 * mode).
 *
 * This is deliberately narrower than the semantic parser `readableScreen`
 * replaced: it never classifies session *output*. It only looks at the last
 * few lines, only below a line that is recognizably the TUI's own input
 * prompt, and only reports a field that positively matched a known shape —
 * an unmatched field stays absent and the chip falls back to a generic label.
 * Nothing here injects keystrokes; the chips' actions are the caller's.
 *
 * One family is read from a different place entirely: OpenCode's minimal
 * interface draws no input box marker at all, only a status row with the
 * agent's name on it, so it is found by that row and by the tab's label rather
 * than by the box above it (`openCodeMini.ts`, and `openCodeFrame` below).
 */

import {
  antigravityFooter,
  antigravityPlaceholderMode,
  isAntigravityHintRow,
  isAntigravityIdleHint,
  isAntigravityTab,
  readAntigravityPicker,
} from "./antigravity";
import { codexModelSegment, codexOutputRow, codexPathTruncated, isCodexTab } from "./codexFooter";
import { isCursorTab, readCursorFrame } from "./cursorAgent";
import { isMuseTab, museStatus } from "./muse";
import { isCopilotTab, readCopilotFrame } from "./copilotStatus";
import {
  isOpenCodeHomeFooter,
  isOpenCodeTab,
  isOpenCodePlaceholder,
  openCodeBannerPath,
  openCodeComposer,
  openCodeFullFooter,
  openCodeMiniRow,
  openCodeTurnFooter,
} from "./openCodeMini";
import { claudeEffortHint, effortHintAbove, isClaudeTmuxNotice, withoutEffortHint } from "./claudeStatus";
import { openCodePermissionShown } from "./openCodeQuestion";
import { isActionRow, isChatRow, isStrayListRow, isUnnumberedRow } from "./selectPrompt";
import { scanAgentList } from "./subagentInput";

export interface SessionStatus {
  /** Codex's reported permission preset or approval mode, separate from Plan. */
  codexPermission?: string;
  /** Working directory, as printed (`~/…` or absolute). */
  path?: string;
  /** Git branch, from `(branch)` beside the path or a ⎇/🌿-marked token. */
  branch?: string;
  /** Model name (claude/opus/sonnet/haiku/fable, gpt-*, codex, gemini, …). */
  model?: string;
  /** Reasoning effort, where the session prints one beside its model
   * (Antigravity: `Gemini 3.8 Flash · high`). */
  effort?: string;
  /** Permission/approval mode (plan, accept edits, bypass permissions, …). */
  mode?: string;
  /** The frame has no room for its mode (Antigravity's footer on a phone-wide
   * pane): `mode` missing then says nothing, not "the default mode". */
  modeHidden?: boolean;
  /** Remaining context, e.g. `85%` — a CLI that prints "used" is flipped. */
  context?: string;
  /** A `/goal` is running: the session keeps taking turns until its condition
   * is met. Present only while the footer says so. */
  goal?: boolean;
}

export interface StatusLineLike {
  text: string;
  frameText?: string;
  /** The row's styled runs, where the caller has them: OpenCode's full TUI
   * says only by colour where its model's name ends and its provider's begins. */
  spans?: readonly { text: string; color?: string }[];
  /** Columns of box edge `readableScreen` took off the row's front: OpenCode
   * 2's `┃` input box is told from the output above it by this. */
  edge?: number;
  /** A frame-only row (the input box's bottom edge) was dropped right above. */
  afterRule?: boolean;
}

/** The input prompt after `readableScreen` stripped the box frame: `>`, `›` or
 * `❯`, alone or followed by the draft being typed. `*` is the YOLO prompt
 * prefix of Qwen Code and Gemini CLI — without it a session in YOLO mode has
 * no readable status at all, and a walk that lands there could not be
 * confirmed. Always ask through `isInputLine`, which scopes the `*`. */
const INPUT_LINE = /^\s*[>›❯*](\s|$)/u;

/** A `*` followed by text is also every markdown bullet an agent prints, and a
 * list at the bottom of a screen whose input box this does not recognize would
 * be taken for the frame — cutting the answer's last lines out of the chat. */
const STAR_DRAFT = /^\s*\*\s+\S/u;
/** Both YOLO prompts come with the word: Qwen Code prints `YOLO mode` under its
 * box, Gemini CLI `YOLO Ctrl+Y` over it. */
const YOLO_WORD = /\byolo\b/iu;
/** Non-blank rows looked through, each way, for that word — enough for a
 * three-line draft between the `*` and Qwen's footer. */
const YOLO_REACH = 4;

/** Whether row `index` is an agent's input line. A bare `*` is; a `*` with a
 * draft after it only where YOLO is written beside the box. */
function isInputLine(lines: readonly StatusLineLike[], index: number): boolean {
  const text = lines[index].text;
  if (!INPUT_LINE.test(text)) return false;
  if (!STAR_DRAFT.test(text)) return true;
  for (const step of [-1, 1]) {
    let seen = 0;
    for (let row = index + step; row >= 0 && row < lines.length && seen < YOLO_REACH; row += step) {
      const other = lines[row].text;
      if (!other.trim()) continue;
      seen += 1;
      if (YOLO_WORD.test(other)) return true;
    }
  }
  return false;
}

/** How far up from the bottom the input line may sit. The box is always the
 * bottom of a live TUI frame; anything higher is quoted output. */
const SEARCH_WINDOW = 8;
/** Where Claude Code's agent list under its footer begins (`● main`, one
 * `◯ general-purpose  Screen …` row per subagent), or `lines.length` without
 * one. It grows a row per agent, so the box above it is looked for from here:
 * counted from the screen's bottom, four agents put the box past
 * `SEARCH_WINDOW`, and the box and footer read as a dialog. */
function agentListStart(lines: readonly StatusLineLike[]): number {
  const tail = lines.slice(-SEARCH_WINDOW * 4);
  const found = scanAgentList(tail.map((line) => line.text));
  return found ? lines.length - tail.length + found.start : lines.length;
}

/** Codex's footer row: `  <model> <effort> · <dir>`, more segments after it
 * on 0.177 (`· <thread title> · Main [default]`). */
export function isCodexFooterRow(text: string): boolean {
  const [model, directory = ""] = text.trim().split(/\s+·\s+/u, 2);
  return /^ {2}\S/u.test(text) && codexModelSegment(model, {}, true) && PATH.test(directory.trim());
}

/** The full-width rule Codex 0.177 draws between its input box and footer. */
export const CODEX_BOX_RULE = /^\s*─{8,}\s*$/u;

/** Codex keeps its model and directory beneath even a draft taller than the
 * generic frame scan. Walk back from that footer through its indented rows. */
export function codexComposerFrame(lines: readonly StatusLineLike[]): { start: number; footer: number } | null {
  let index = lines.length - 1;
  while (index >= 0 && !lines[index].text.trim()) index -= 1;
  if (/^\s+(?:← for agents\b|\? for shortcuts\b|tab to queue message\b|⚠.*\bf2 to view\b)/u.test(lines[index]?.text ?? "")) index -= 1;
  const footer = index;
  if (!isCodexFooterRow(lines[footer]?.text ?? "")) return null;
  if (CODEX_BOX_RULE.test(lines[index - 1]?.text ?? "")) index -= 1;
  for (index -= 1; index >= 0; index -= 1) {
    const { text } = lines[index];
    if (/^›(?:\s|$)/u.test(text)) return { start: index, footer };
    if (text.trim() && !/^ {2}/u.test(text)) break;
  }
  return null;
}

/** Status lines read below the input line. Claude Code draws at most a mode
 * line plus a statusline/shortcut line. */
const MAX_STATUS_LINES = 3;

/** The first row under the input box whose input line is `inputIndex`: past
 * the box's bottom edge where the screen shows one, so the rows of a wrapped
 * draft are never read as status (`…up to 15` / `opus and 15 sonnet…` once
 * tagged a tab `opus and`). Without an edge, the row after the input line. */
function belowInputBox(lines: readonly StatusLineLike[], inputIndex: number, bottom: number): number {
  for (let index = inputIndex + 1; index < bottom; index += 1) if (lines[index].afterRule) return index;
  return inputIndex + 1;
}

/** Field separators the CLIs actually print between status facts. */
const SEGMENT_SPLIT = /\s{2,}|\s[·•|]\s/u;

/** Mode phrases, most specific first. The Qwen Code shapes ("YOLO mode",
 * "⏸ Ask permissions", "Auto mode", each with a "(shift + tab to cycle)"
 * suffix in the same segment) come from its `AutoAcceptIndicator`, read out of
 * the installed CLI — English locale only, which is also the CLI's default.
 * Bare "auto" — Codex's middle approval mode — is matched last and only as a
 * segment of its own: unanchored it would claim Claude Code's "auto-compact"
 * context notice and any path with an `auto` component. */
const MODES: [RegExp, string][] = [
  [/\bplan mode\b/iu, "plan"],
  [/\baccept edits\b/iu, "accept edits"],
  [/\bauto-accept\b/iu, "auto-accept"],
  [/\bbypass(?:ing)? permissions\b/iu, "bypass permissions"],
  [/\bdefault mode\b/iu, "default"],
  [/\bread only\b/iu, "read only"],
  [/\bfull access\b/iu, "full access"],
  [/\byolo mode\b/iu, "yolo"],
  [/\bask permissions\b/iu, "ask permissions"],
  [/\bauto mode\b/iu, "auto"],
  // Claude Code 2.1.284+ names its ordinary mode (`⏸ manual mode on`).
  [/\bmanual mode\b/iu, "default"],
  [/^[⏵⏩▶›>\s]*auto(?:\s+on)?$/iu, "auto"],
];

/** Codex 0.155 leaves its ordinary permission mode out of the footer. A
 * Shift+Tab change is confirmed once in history instead, immediately above
 * the redrawn input box (`• Permissions updated to Ask for approval`). The
 * phone's mode walk must read that confirmation: treating the footer's silence
 * as "still Working" makes it press Shift+Tab again and undo the requested
 * Auto switch. Both workspace reviewers are the phone's `auto` choice; they
 * differ in who reviews a risky action, not in the workspace access it grants. */
const CODEX_AGENT = /codex/iu;
const CODEX_PERMISSION_UPDATE = /^•\s+Permissions updated to (\S.*)$/u;
const CODEX_APPROVAL_MODE = /^(?:Ask for approval|Approve for me)$/iu;
const CODEX_PERMISSION_PROFILE = /^(?:Read Only|Workspace|Full Access)$/iu;
const CODEX_UPDATE_REACH = 6;

function codexUpdatedMode(
  lines: readonly StatusLineLike[],
  inputIndex: number,
  agentLabel?: string,
): string | undefined {
  if (!agentLabel || !CODEX_AGENT.test(agentLabel)) return undefined;
  let seen = 0;
  for (let index = inputIndex - 1; index >= 0 && seen < CODEX_UPDATE_REACH; index -= 1) {
    const text = lines[index].text.trim();
    if (!text) continue;
    seen += 1;
    const match = CODEX_PERMISSION_UPDATE.exec(text);
    if (!match) continue;
    return match[1];
  }
  return undefined;
}

/** Model families the chip recognizes. A token, never a sentence. A Claude
 * id needs its suffix (`claude-opus-5-5`): bare `claude` is the CLI's own
 * name, which footer notices print (`Try claude doctor`, `claude update`,
 * `@anthropic-ai/claude-code`, a `\.claude\` path), and the chip said
 * `claude` instead of the session's model. A family's name takes the word
 * after it only as a version (`Opus 5.6`), never `opus and`. */
const MODEL =
  /\b(claude-(?!code\b)[\w.-]+|(?:opus|sonnet|haiku|fable|mythos)(?:[ -]\d[\w.]*)?|gpt-[\w.-]+|codex(?:-[\w.-]+)?|o[134](?:-mini)?|gemini[\w.-]*|qwen[\w.:-]*|llama[\w.:-]*|deepseek[\w.:-]*|mistral[\w.:-]*)\b/giu;

/** An environment variable's name (`CLAUDE_CODE_USE_POWERSHELL_TOOL`, from
 * Claude Code 2.1.337's tip under its box), or a token set like one
 * (`GEMINI_MODEL=…`): never a model. An Ollama quant tag keeps its
 * underscores (`qwen3:8b-q4_K_M`) because it is not all capitals. */
const ENV_NAME = /^[A-Z][A-Z\d]*_[A-Z\d_]*$/u;

/** The first model token in `text` that is not an environment variable. */
function modelToken(text: string): string | undefined {
  for (const match of text.matchAll(MODEL)) {
    const after = text[(match.index ?? 0) + match[0].length];
    if (!ENV_NAME.test(match[1]) && after !== "=") return match[1];
  }
  return undefined;
}

/** A working directory as the CLIs print one: `~`, `~/…`, `/…` or `C:\…` — alone
 * or after the `user@host:` a custom statusline copied from a shell prompt
 * opens with (`me@box:~/proj (main*)`). */
const PATH = /(?:^|\s|[\w.-]+@[\w.-]+:)(~(?:[/\\][^\s]*)?|\/[^\s]+|[A-Za-z]:\\[^\s]+)(?=\s|$)/u;

/** `(branch)` — no spaces inside, at least one letter, so "(shift+tab to
 * cycle)" and "(3)" stay unmatched. */
const PAREN_BRANCH = /\(([^()\s]*[A-Za-z][^()\s]*)\)/u;
/** A branch named by a git glyph or prefix: `⎇ main`, `🌿 main`, `git:main`. */
const MARKED_BRANCH = /(?:[⎇]|🌿|\bgit:)\s*([\w./-]+)/u;

/** A "used" figure as the remaining one, `25` → `75%`, keeping one decimal
 * where the CLI printed one. */
function remainingPercent(used: string): string {
  const left = Math.min(100, Math.max(0, 100 - Number.parseFloat(used)));
  return `${Math.round(left * 10) / 10}%`;
}

/** A running goal, as the footers print it: Claude Code's `◎ /goal active
 * (3m)` (2.1.283, beside the mode), Codex's `Pursuing goal (…)` (0.153). A
 * paused or met goal says something else and is not one. Tested before the
 * path, which would otherwise read `/goal` as a directory. */
const GOAL_ACTIVE = /(?:^|\s)\/goal active\b|^pursuing goal\b/iu;

function classify(segment: string, status: SessionStatus) {
  if (GOAL_ACTIVE.test(segment)) {
    status.goal = true;
    return;
  }
  // "ctx" is the short label Grok Build and many custom statuslines print.
  // A figure followed by "used" is flipped, so the chip always reads remaining.
  if (!status.context && /context|\bctx\b/iu.test(segment)) {
    const percent = /(\d{1,3}(?:\.\d+)?)\s?%(\s+(?:context\s+)?used\b)?/iu.exec(segment);
    if (percent) {
      status.context = percent[2] ? remainingPercent(percent[1]) : `${percent[1]}%`;
      return;
    }
  }
  // Gemini's footer says "NN% used" without the word "context". Only a
  // segment that is nothing but that figure counts — a percentage inside a
  // sentence is not a context readout.
  if (!status.context) {
    const used = /^(\d{1,3}(?:\.\d+)?)\s?%\s+(?:context\s+)?used$/iu.exec(segment);
    if (used) {
      status.context = remainingPercent(used[1]);
      return;
    }
  }
  if (!status.mode) {
    for (const [pattern, name] of MODES) {
      if (pattern.test(segment)) {
        status.mode = name;
        return;
      }
    }
  }
  if (!status.path) {
    const path = PATH.exec(segment);
    // A path cut short by the pane's width (`~/work/pro…`) is no path: it would
    // stand in front of the tab's real one.
    if (path?.[1].endsWith("…")) return;
    if (path) {
      status.path = path[1];
      if (!status.branch) {
        const branch = PAREN_BRANCH.exec(segment.slice(path.index + path[0].length));
        // A prompt-style statusline marks a dirty tree with `*` (`(main*)`); git
        // refuses `*` in a ref name, so it is never part of the branch.
        if (branch) status.branch = branch[1].replace(/\*$/u, "");
      }
      return;
    }
  }
  if (!status.branch) {
    const branch = MARKED_BRANCH.exec(segment);
    if (branch) {
      status.branch = branch[1];
      return;
    }
  }
  if (!status.model) {
    const model = modelToken(segment);
    if (model) status.model = model;
  }
}

/** Gemini CLI's approval mode, drawn on the row *above* its input box — the
 * status row's `ApprovalModeIndicator`, read out of the 0.56.0 bundle and
 * unchanged in 0.60.0: the mode word, then the key that leaves it. In its
 * default mode the row is the hint alone and names no mode, which the Gemini
 * family reads as its silent default. Whole segments only, so a sentence of
 * output that happens to start with "plan" is never a mode. */
const GEMINI_MODE = /^(?:(auto-accept edits|plan) \S+ to (?:plan|manual)|(YOLO) \S+)$/u;
const GEMINI_DEFAULT_HINT = /^\S+ to accept edits$/u;
/** Non-blank rows above the input line the indicator may sit in: the next one
 * up, or a couple further when a narrow window stacks the status row. */
const ABOVE_REACH = 3;

/** Gemini's indicator above the input line at `inputIndex`: the row it is on,
 * and the mode it names (`undefined` for the default hint). */
function geminiIndicatorAbove(
  lines: readonly StatusLineLike[],
  inputIndex: number,
): { row: number; mode?: string } | null {
  let seen = 0;
  for (let row = inputIndex - 1; row >= 0 && seen < ABOVE_REACH; row -= 1) {
    const text = lines[row].text.trim();
    if (!text) continue;
    seen += 1;
    for (const raw of text.split(SEGMENT_SPLIT)) {
      const segment = raw.trim();
      const match = GEMINI_MODE.exec(segment);
      if (match) return { row, mode: match[1] === "auto-accept edits" ? "accept edits" : (match[1] ?? match[2]).toLowerCase() };
      if (GEMINI_DEFAULT_HINT.test(segment)) return { row };
    }
  }
  return null;
}

/**
 * OpenCode's live area, for a tab whose label names it: `mini`'s
 * (`openCodeMiniFrame`) or, when the last row is not mini's status row, the
 * full TUI's composer (`openCodeFullFrame`).
 */
function openCodeFrame(
  lines: readonly StatusLineLike[],
  agentLabel?: string,
): { start: number; status: SessionStatus } | null {
  if (!isOpenCodeTab(agentLabel)) return null;
  let index = lines.length - 1;
  while (index >= 0 && !lines[index].text.trim()) index -= 1;
  if (index < 0 || index < lines.length - SEARCH_WINDOW) return null;
  const mini = openCodeMiniFrame(lines, index);
  if (mini) return mini;
  const full = openCodeFullFrame(lines, index);
  if (full || !isOpenCodeHomeFooter(lines[index].text)) return full;
  // The start screen's own footer sits under the box's.
  let footer = index - 1;
  while (footer >= 0 && !lines[footer].text.trim()) footer -= 1;
  return footer < 0 ? null : openCodeFullFrame(lines, footer);
}

/**
 * `mini`'s live area, whose status row is `index` (`openCodeMiniRow`): the
 * `┃` box above it — its placeholder, a draft, or, empty, nothing
 * `readableScreen` keeps — and the blank rows around it. A draft is left in
 * the reading view, the harmless direction. The model, where the row had no
 * room for it, comes from the last turn footer (`Build · gemma4:e4b · 16.9s`).
 */
function openCodeMiniFrame(
  lines: readonly StatusLineLike[],
  index: number,
): { start: number; status: SessionStatus } | null {
  const row = openCodeMiniRow(lines[index].text);
  if (!row) return null;
  let start = index;
  while (start > 0) {
    const above = lines[start - 1];
    if (!above.text.trim() || (above.edge ?? 0) > 0 || isOpenCodePlaceholder(above.text)) start -= 1;
    else break;
  }
  const status: SessionStatus = {};
  const folder = openCodeBannerPath(lines);
  if (folder) status.path = folder;
  if (row.mode) status.mode = row.mode;
  if (row.model) status.model = row.model;
  if (row.variant) status.effort = row.variant;
  if (row.context) status.context = row.context;
  if (!status.model || status.model.endsWith("…")) {
    for (let above = start - 1; above >= 0; above -= 1) {
      const footer = openCodeTurnFooter(lines[above].text);
      if (!footer) continue;
      if (footer.model) status.model = footer.model;
      break;
    }
  }
  return { start, status };
}

/**
 * The full TUI's composer, whose last row is `footer`: the agent row in the
 * box right above it (only its bottom edge between them, which
 * `readableScreen` drops), and above that the box's blank rows and its
 * placeholder. A draft is left in the reading view, as `--mini`'s is.
 *
 * The agent row is the agent, model and variant (`Build · Muse Spark 1.3
 * Free · high`), the footer the context the session holds. The working hint
 * on the footer is `agentBusy`'s to read.
 */
function openCodeFullFrame(
  lines: readonly StatusLineLike[],
  footer: number,
): { start: number; status: SessionStatus } | null {
  const facts = openCodeFullFooter(lines[footer].text);
  if (!facts) return null;
  let index = footer - 1;
  while (index >= 0 && index >= footer - 2 && !lines[index].text.trim()) index -= 1;
  if (index < 0 || index < footer - 2) return null;
  const composer = openCodeComposer(lines[index]);
  if (!composer) return null;
  let start = index;
  while (start > 0) {
    const above = lines[start - 1].text;
    if (!above.trim() || isOpenCodePlaceholder(above)) start -= 1;
    else break;
  }
  const status: SessionStatus = {};
  if (facts.path) status.path = facts.path;
  if (facts.branch) status.branch = facts.branch;
  if (composer.mode) status.mode = composer.mode;
  if (composer.model) status.model = composer.model;
  if (composer.variant) status.effort = composer.variant;
  if (facts.context) status.context = facts.context;
  return { start, status };
}

/**
 * Google Antigravity's frame, for a tab whose label names it: the footer it
 * keeps under its input box — `? for shortcuts` on the left, the model and its
 * reasoning effort right-aligned — and, while `/model` has a dialog open,
 * where that dialog begins.
 *
 * Both are here because Antigravity is read like no other family. Its footer
 * prints the model as a *phrase* (`Gemini 3.8 Flash · high`), which `classify`
 * read as the token "Gemini" with the rest dropped. And it draws the `/model`
 * dialog *under* the box, with its highlight marked by the same `>` the box
 * uses, so the input line the ordinary scan finds while one is open is a model
 * row — with the dialog's own rows read as the status beneath it. The frame
 * therefore starts at the box above the dialog, and everything below it is the
 * dialog the model sheet is already showing.
 */
function antigravityFrame(
  lines: readonly StatusLineLike[],
  agentLabel?: string,
): { start?: number; footer: number; status: SessionStatus } | null {
  if (!isAntigravityTab(agentLabel)) return null;
  let index = lines.length - 1;
  while (index >= 0 && !lines[index].text.trim()) index -= 1;
  if (index < 0) return null;
  const footer = antigravityFooter(lines[index].text);
  // A footer that is only its hint (a narrow pane drops the model beside
  // `Press up to edit queued messages`) is still this family's frame: it names
  // no model, and the generic scan must not name one from the rows above it.
  if (!footer && !isAntigravityHintRow(lines[index].text)) return null;
  const status: SessionStatus = {};
  if (footer) status.model = footer.model;
  if (footer?.effort) status.effort = footer.effort;
  if (footer?.mode) status.mode = footer.mode;
  // Without room the footer drops mode and model together; the empty box
  // still names the mode. An idle box naming none is the default mode.
  if (!footer) {
    const mode = antigravityPlaceholderMode(lines, index);
    if (mode) status.mode = mode;
    else if (!isAntigravityIdleHint(lines[index].text)) status.modeHidden = true;
  }
  const picker = readAntigravityPicker(lines);
  return { ...(picker ? { start: picker.frameStart } : {}), footer: index, status };
}

/**
 * The model a session's status names, composed for display: the model, with
 * the reasoning effort beside it where the session prints one (Antigravity).
 * The one composition for every surface that shows it — the phone's model
 * chip, and the desktop's tab tag that the phone's tab cards carry
 * (`lib/agents/agentModel.screenModelTag`).
 */
export function statusModelTag(status: SessionStatus | null | undefined): string | undefined {
  if (!status?.model) return undefined;
  return status.effort ? `${status.model} · ${status.effort}` : status.model;
}

/** Claude Code's notice under `/model` (`⎿ Set model to Sonnet 5.5 and saved
 * as your default…`). */
const MODEL_SET_NOTICE = /\bSet model to\s+(.+?)(?:\s+(?:and|with|for)\b|\s*[(·]|$)/iu;

/** The model `/model` has just switched to, when that notice is the last thing
 * printed above the input box (only blank rows and frame strokes between). A
 * custom statusline refreshes on a timer or the next message, so for a moment
 * after the switch its row still names the old model; the notice is newer.
 * Once anything else is printed the footer is the reading again. */
function modelJustSet(lines: readonly StatusLineLike[], inputIndex: number): string | undefined {
  for (let index = inputIndex - 1; index >= 0; index -= 1) {
    const text = lines[index].text.trim();
    if (!text || /^[─━═\-\s]+$/u.test(text)) continue;
    const named = MODEL_SET_NOTICE.exec(text)?.[1];
    return named ? modelToken(named) : undefined;
  }
  return undefined;
}

/**
 * The status the session is showing right now, or `null` when the bottom of
 * the screen is not a TUI input frame (mid-scroll output, a full-screen
 * dialog, a shell).
 */
export function sessionStatus(
  lines: readonly StatusLineLike[],
  agentLabel?: string,
  composer?: ReturnType<typeof codexComposerFrame>,
): SessionStatus | null {
  const mini = openCodeFrame(lines, agentLabel);
  if (mini) return mini.status;
  const antigravity = antigravityFrame(lines, agentLabel);
  if (antigravity) return antigravity.status;
  const muse = isMuseTab(agentLabel) ? museStatus(lines, SEARCH_WINDOW) : null;
  if (muse) return muse;
  // Cursor's `→` box is no input line the generic scan knows; its footer is
  // read by shape (`cursorAgent.ts`), and a screen without it is no frame.
  if (isCursorTab(agentLabel)) return readCursorFrame(lines, agentLabel)?.status ?? null;
  // Copilot keeps its path and branch over the box and its model under it.
  const copilot = readCopilotFrame(lines, agentLabel);
  if (copilot) return copilot.status;
  // Without its footer a Copilot screen is a dialog (`/statusline` previews a
  // model of its own), not a frame: nothing under a `❯` is a status.
  if (isCopilotTab(agentLabel)) return null;
  if (isOpenCodeTab(agentLabel) && openCodePermissionShown(lines)) return null;
  const bottom = agentListStart(lines);
  const codex = isCodexTab(agentLabel);
  let inputIndex = composer?.start ?? -1;
  for (let index = bottom - 1; inputIndex < 0 && index >= 0 && index >= bottom - SEARCH_WINDOW; index -= 1) {
    if (!isInputLine(lines, index)) continue;
    // A highlighted dialog row opens with the input line's `❯`; the rows under
    // it are its answers (the `/model` picker's `3. Haiku 5.5`), not a status.
    if (OPTION_ROW.test(lines[index].text) || isActionRow(lines, index) || isUnnumberedRow(lines, index) || isStrayListRow(lines, index)) return null;
    inputIndex = index;
    break;
  }
  if (inputIndex < 0) return null;
  const status: SessionStatus = {};
  let codexProfile: string | undefined;
  let codexApproval: string | undefined;
  let read = 0;
  const below = composer?.footer ?? belowInputBox(lines, inputIndex, bottom);
  for (let index = below; index < bottom && read < MAX_STATUS_LINES; index += 1) {
    const text = lines[index].text.trim();
    if (!text || isClaudeTmuxNotice(text) || (codex && (codexOutputRow(text) || CODEX_BOX_RULE.test(text)))) continue;
    read += 1;
    const effort = claudeEffortHint(text);
    if (effort) status.effort = effort;
    let column = 0;
    for (const segment of withoutEffortHint(text).split(SEGMENT_SPLIT)) {
      const fact = segment.trim();
      if (codex && CODEX_PERMISSION_PROFILE.test(fact)) codexProfile = fact;
      if (codex && CODEX_APPROVAL_MODE.test(fact)) codexApproval = fact;
      // Codex's footer opens with its model and effort, whatever the model is called.
      const modelColumn = codex && codexModelSegment(fact, status, read === 1 && column === 0);
      column += 1;
      if (!modelColumn) classify(fact, status);
    }
  }
  if (!status.effort) {
    const hint = effortHintAbove(lines, inputIndex);
    if (hint) status.effort = hint.effort;
  }
  if (codex && codexPathTruncated(status.path)) delete status.path;
  // Claude Code prints its goal at the right end of its last footer row, under
  // a custom statusline that can wrap to several rows on a narrow pane — past
  // the rows read above. The phrase is only ever the footer's, so every row of
  // the frame is looked through for it.
  for (let index = below; !status.goal && index < bottom; index += 1) {
    if (lines[index].text.split(SEGMENT_SPLIT).some((segment) => GOAL_ACTIVE.test(segment.trim()))) status.goal = true;
  }
  if (!status.mode) {
    const mode = geminiIndicatorAbove(lines, inputIndex)?.mode;
    if (mode) status.mode = mode;
  }
  if (codex) {
    const updated = codexUpdatedMode(lines, inputIndex, agentLabel);
    const permission = codexProfile && codexProfile.toLowerCase() !== "workspace"
      ? codexProfile : codexApproval ?? codexProfile ?? updated;
    if (permission) status.codexPermission = permission;
    const mode = updated?.toLowerCase();
    if (!status.mode && mode) {
      if (CODEX_APPROVAL_MODE.test(mode) || mode === "default" || mode === "workspace") status.mode = "auto";
      else if (mode === "auto" || mode === "read only" || mode === "full access") status.mode = mode;
    }
  }
  const switched = modelJustSet(lines, inputIndex);
  if (switched && switched !== status.model) status.model = switched;
  return status;
}

/** A path shortened for a chip-width readout: the last two components, with
 * the home prefix kept as `~`. The full path belongs in the title attribute. */
export function shortenPath(path: string): string {
  const parts = path.replace(/[\\/]+$/u, "").split(/[\\/]/u).filter(Boolean);
  if (parts.length <= 2) return path;
  return `…/${parts.slice(-2).join("/")}`;
}

/** A numbered dialog row (`❯ 1. Yes`), which opens with the same marker as the
 * input line. It is a question waiting for an answer, never the composer —
 * and so is a multi-select question's unnumbered `❯ Submit` (`isActionRow`)
 * and the highlighted row of an unnumbered dialog (`isUnnumberedRow`), and a
 * preview question's `❯ Chat about this` (`isChatRow`), and the `/model`
 * picker's `❯ ▸ More models`. */
const OPTION_ROW = /^\s*[>›❯*]\s*(?:\d{1,2}[.)]|[▸▶►])\s/u;

/** The rule an agent draws across the top of its input box, with the project
 * or model name sitting in it (`──────── my-project ─`). `readableScreen`
 * drops the strokes but preserves the original in `frameText`, so the input
 * frame can still be distinguished from an ordinary output line. */
function labelledRule(text: string) {
  if (!/[─―—]{8,}/u.test(text)) return false;
  const rest = text.replace(/[\s─―—-]+/gu, "");
  return rest.length > 0 && rest.length <= 32;
}

/**
 * Where the frame an agent TUI pins to the bottom of every screen begins — its
 * input box and the status/shortcut lines under it — or `lines.length` when the
 * bottom of the screen is not one.
 *
 * The reading view cuts there. Nothing is lost: the composer below *is* that
 * input box, `sessionStatus` reads the same lines into the chips beside it, and
 * the shortcut hints name keys a phone has no way to press. Painted as well,
 * they only pushed the output the reader came for off the top of the screen.
 *
 * The scoping is `sessionStatus`'s, plus one guard: a select dialog's rows open
 * with the same marker as the input line, and hiding a question the session is
 * waiting on would be the one unrecoverable mistake here.
 */
export function inputFrameStart(
  lines: readonly StatusLineLike[],
  agentLabel?: string,
): number {
  const mini = openCodeFrame(lines, agentLabel);
  if (mini) return mini.start;
  // Antigravity's picker is drawn under the box: the frame is both, and the
  // sheet is already showing its rows. Without one the ordinary scan below
  // finds the box on its own.
  if (isOpenCodeTab(agentLabel) && openCodePermissionShown(lines)) return lines.length;
  const copilot = readCopilotFrame(lines, agentLabel);
  if (copilot) return copilot.start;
  if (isCursorTab(agentLabel)) return readCursorFrame(lines, agentLabel)?.start ?? lines.length;
  const antigravity = antigravityFrame(lines, agentLabel);
  let start = antigravity?.start ?? -1;
  const bottom = agentListStart(lines);
  for (let index = bottom - 1; start < 0 && index >= 0 && index >= bottom - SEARCH_WINDOW; index -= 1) {
    const text = lines[index].text;
    if (!isInputLine(lines, index)) continue;
    if (OPTION_ROW.test(text) || isActionRow(lines, index) || isUnnumberedRow(lines, index) || isChatRow(lines, index) || isStrayListRow(lines, index)) return lines.length;
    start = index;
  }
  if (start < 0) return lines.length;
  // Gemini CLI draws its mode on a row over the box; it is the frame's too.
  const indicator = geminiIndicatorAbove(lines, start);
  if (indicator) start = indicator.row;
  // The box's own top edge and the blank rows the TUI keeps above it belong to
  // the frame; left behind they would trail the output with a rule and a gap.
  while (start > 0) {
    const above = lines[start - 1].frameText ?? lines[start - 1].text;
    if (!above.trim() || labelledRule(above) || claudeEffortHint(lines[start - 1].text)) start -= 1;
    else break;
  }
  return start;
}

/** How many of a row's columns carry a field `sessionStatus` reports.
 *
 * This is the question "is this row *columned*" — the path, model and context
 * a TUI prints under its box — asked so that a sentence of output cannot
 * answer it. A prompt or an answer is one segment however many fields can be
 * read out of it (`~/tabtivity/projects/app (main)`, `Running /usr/bin/foo
 * (again) now`); Gemini's under-box row is four (`~/proj  main
 * gemini-2.5-pro  25% used`). Two or more columns is a status row. */
export function statusColumns(text: string): number {
  let columns = 0;
  const found: SessionStatus = {};
  for (const segment of text.trim().split(SEGMENT_SPLIT)) {
    const before = Object.keys(found).length;
    classify(segment.trim(), found);
    if (Object.keys(found).length > before) columns += 1;
  }
  return columns;
}

/** How many columns a row is printed in at all, status or not — what tells a
 * TUI's columned key-hint footer (`⏎ send   ⇧⏎ newline   ⌃C quit`) from a
 * sentence that opens with the same key. */
export function columnCount(text: string): number {
  return text.trim().split(SEGMENT_SPLIT).filter((s) => s.trim() !== "").length;
}
