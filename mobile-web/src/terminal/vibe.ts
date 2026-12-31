/**
 * Mistral Vibe's dialogs, read off the screen (3.2.7). It is a full-screen TUI
 * whose rows carry no numbers: its `/model` list and the thinking levels that
 * follow it, and the pages it shows before its input box.
 *
 *     Select Model
 *      /  Search models
 *        Default  (currently Mistral Large 4)
 *      › mistral-medium
 *        mistral-small
 *     ↑↓/jk navigate  Enter save
 *     s session only  / search  Esc cancel
 *
 * `›` marks the value in use. The highlight the arrows move is only a
 * background colour, so it is taken from the line's spans; a frame without
 * one highlighted row is not read.
 */
import type { SelectOption, SelectPrompt } from "./selectPrompt";

export function isVibeTab(agentLabel: string | undefined): boolean {
  return /vibe|mistral/iu.test(agentLabel ?? "");
}

interface Line { text: string; spans?: readonly { text: string; background?: string }[] }

const LEFT = "\u001b[D";
const RIGHT = "\u001b[C";
const UPDATE_LATER = "Continue with current version";

/** The words of a line drawn on a background of their own. */
function highlight(line: Line): string | undefined {
  return line.spans?.find((span) => span.background && span.text.trim())?.text.trim();
}

function findLast(lines: readonly Line[], pattern: RegExp): number {
  for (let index = lines.length - 1; index >= 0; index -= 1) if (pattern.test(lines[index].text)) return index;
  return -1;
}

function prompt(rows: Omit<SelectOption, "index" | "number">[], current: number, title: string, start: number, question: number, context = question): SelectPrompt | null {
  if (rows.length === 0 || current < 0) return null;
  return {
    options: rows.map((row, index) => ({ ...row, index, number: index + 1 })),
    current, title, start, question, context, untested: "agents.vibe.dialogs",
  };
}

/** `Select Model`, `Select Thinking Level`: Enter saves the highlighted row. */
function readList(lines: readonly Line[]): SelectPrompt | null {
  const title = findLast(lines, /^\s*Select [A-Z][A-Za-z ]*$/u);
  if (title < 0) return null;
  const rows: Omit<SelectOption, "index" | "number">[] = [];
  let start = -1;
  let current = -1;
  for (let index = title + 1; index < lines.length; index += 1) {
    const text = lines[index].text.trim();
    if (/^↑↓\/jk navigate\b/u.test(text)) {
      return /\bEnter save\b/u.test(`${text} ${lines[index + 1]?.text ?? ""}`)
        ? prompt(rows, current, lines[title].text.trim(), start, title) : null;
    }
    if (!text || /^\/\s/u.test(text)) continue;
    if (start < 0) start = index;
    if (highlight(lines[index])) {
      if (current >= 0) return null;
      current = rows.length;
    }
    const [label, ...note] = text.replace(/^›\s*/u, "").split(/\s{2,}/u);
    const description = [...(text.startsWith("›") ? ["(current)"] : []), ...note].join(" ");
    rows.push({ label, ...(description ? { description } : {}) });
  }
  return null;
}

/** Two buttons side by side, walked with ←/→: the folder trust and the update
 * notice. Each starts on the yes, which `/model` + Enter would press. */
function readButtons(lines: readonly Line[]): SelectPrompt | null {
  const question = findLast(lines, /^\s*(?:Trust this folder\?|A new Vibe release is available)\s*$/u);
  if (question < 0) return null;
  const start = lines.findIndex((line, index) => index > question && /^\s*(?:1\. Trust folder\s|Update now\s)/u.test(line.text));
  if (start < 0 || !lines.slice(start + 1, start + 3).some((line) => /←→ navigate/u.test(line.text))) return null;
  const labels = lines[start].text.trim().split(/\s{2,}/u);
  const current = labels.indexOf(highlight(lines[start]) ?? "");
  let context = question;
  while (context > 0 && lines[context - 1].text.trim()) context -= 1;
  return prompt(labels.map((label, at) => ({
    label: label.length > 12 && UPDATE_LATER.startsWith(label) ? UPDATE_LATER : label.replace(/^\d\.\s+/u, ""),
    keys: [...Array.from({ length: Math.abs(at - current) }, () => (at > current ? RIGHT : LEFT)), "\r"],
  })), current, lines[question].text.trim(), start, question, context);
}

/** The first run: the welcome, the theme and the way to sign in. */
function readFirstRun(lines: readonly Line[]): SelectPrompt | null {
  const welcome = findLast(lines, /^[\s│]*Welcome to Mistral Vibe - /u);
  const go = findLast(lines, /^\s*Enter continue\s*$/u);
  if (welcome >= 0 && go > welcome) return prompt([{ label: "Continue", keys: ["\r"] }], 0, "Welcome to Mistral Vibe", go, welcome);

  const theme = findLast(lines, /^\s*Select your preferred theme\s*$/u);
  if (theme >= 0) {
    const names: string[] = [];
    let current = -1;
    let start = -1;
    for (let index = theme + 1; index < lines.length && lines[index].text.trim() !== "Preview"; index += 1) {
      const text = lines[index].text.trim();
      if (!text) continue;
      if (start < 0) start = index;
      const boxed = /│\s*(\S+)\s*│/u.exec(text);
      if (boxed) current = names.length;
      names.push(boxed ? boxed[1] : text);
    }
    return prompt(names.map((label) => ({ label })), current, lines[theme].text.trim(), start, theme);
  }

  const method = findLast(lines, /^\s*Choose your sign in method\s*$/u);
  if (method < 0) return null;
  const rows: Omit<SelectOption, "index" | "number">[] = [];
  let current = -1;
  let start = -1;
  let opens = true;
  for (let index = method + 1; index < lines.length; index += 1) {
    const text = lines[index].text.trim();
    if (/^↑↓\/jk navigate\b/u.test(text)) return prompt(rows, current, lines[method].text.trim(), start, method);
    if (!text || text === "or" || text === "Recommended") {
      opens = true;
      continue;
    }
    if (opens) {
      if (start < 0) start = index;
      if (/^>/u.test(text)) current = rows.length;
      rows.push({ label: text.replace(/^>\s*│?\s*/u, "") });
    } else {
      rows[rows.length - 1].description = text;
    }
    opens = false;
  }
  return null;
}

/** The dialog Vibe is showing, as rows to tap, or `null`. */
export function readVibeDialog(lines: readonly Line[]): SelectPrompt | null {
  return readList(lines) ?? readButtons(lines) ?? readFirstRun(lines);
}

/** Its page for pasting an API key: a text field, so no rows, but words typed
 * for the composer would land in it. */
export function vibeKeyEntryShown(lines: readonly Line[], agentLabel: string | undefined): boolean {
  return isVibeTab(agentLabel) && lines.some((line) => /^\s*Paste API key\s*$/u.test(line.text))
    && lines.some((line) => /^\s*Get your Mistral API key\s*$/u.test(line.text));
}
