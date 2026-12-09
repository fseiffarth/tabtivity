// A composer's `/resume`, read as the Resume menu's (docs/chat_resume_plan.md).
//
// The CLI's own resume command opens a picker drawn only on its terminal, so
// a Chat composer takes the command over: bare, it opens the earlier chats of
// the folder; with words, it names one of them. Pure, no Tauri: the desktop's
// Reader and the phone's Chat both read it.

import { MAX_SUGGESTIONS, type SlashSuggestion } from "../mobile-web/src/slashCommands";

/** Which commands are each CLI's resume, by the tab's `cmd`. `/resume` is
 * taken for every CLI with a Resume menu; OpenCode's TUI lists its sessions
 * under `/sessions` (its docs; not probed). */
const RESUME_COMMANDS: Record<string, readonly string[]> = {
  claude: ["/resume"],
  codex: ["/resume"],
  opencode: ["/resume", "/sessions"],
  agy: ["/resume"],
  copilot: ["/resume"],
  muse: ["/resume"],
  "cursor-agent": ["/resume"],
};

/** The command the `/` menu offers for it. */
export const RESUME_COMMAND = "/resume";

/**
 * Whether `line` is `agent`'s resume command, and what follows it: `""` for a
 * bare one, the words otherwise (spaces squeezed); `null` for any other line,
 * a multi-line draft or an agent without one.
 */
export function resumeCommandOf(agent: string, line: string): string | null {
  const commands = RESUME_COMMANDS[agent];
  const text = line.trim();
  if (!commands || /[\r\n]/u.test(text)) return null;
  const match = /^(\/[^\s/]+)(?:\s+([\s\S]*))?$/u.exec(text);
  if (!match || !commands.includes(match[1].toLowerCase())) return null;
  return (match[2] ?? "").split(/\s+/u).filter(Boolean).join(" ");
}

/** An earlier chat as `matchChats` reads it. */
export interface MatchableChat {
  id: string;
  title: string;
  last?: string;
}

/** The shortest id prefix taken for an id (a git-style short id). */
const MIN_ID_PREFIX = 8;

/** Whether `chat` holds every word of `words` in its first or last prompt —
 * the Resume menu's filter. */
export function chatHasWords(chat: MatchableChat, words: readonly string[]): boolean {
  const text = `${chat.title}\n${chat.last ?? ""}`.toLowerCase();
  return words.every((word) => text.includes(word));
}

/**
 * The chats among `chats` that `query` (a `/resume`'s words) names: the one
 * whose id it is; else the one whose id it begins (eight characters or more,
 * one chat only); else every chat whose first or last prompt holds each word.
 * An empty query names none.
 */
export function matchChats<T extends MatchableChat>(chats: readonly T[], query: string): T[] {
  const typed = query.trim().toLowerCase();
  if (!typed) return [];
  const exact = chats.find((chat) => chat.id.toLowerCase() === typed);
  if (exact) return [exact];
  if (typed.length >= MIN_ID_PREFIX && !/\s/u.test(typed)) {
    const prefixed = chats.filter((chat) => chat.id.toLowerCase().startsWith(typed));
    if (prefixed.length === 1) return prefixed;
  }
  const words = typed.split(/\s+/u);
  return chats.filter((chat) => chatHasWords(chat, words));
}

/** Whether `query` has an id's shape (a uuid, or OpenCode's `ses_…`): one the
 * listed pages may not reach, still worth asking the backend about. */
export function idShaped(query: string): boolean {
  const typed = query.trim();
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(typed) || /^ses_[0-9A-Za-z]{1,64}$/u.test(typed);
}

/**
 * The Chat composer's `/` menu with the Resume menu's `/resume` in it, named
 * by `description`: the CLI's own row takes the description, and a CLI whose
 * catalog has none (OpenCode, Copilot, Antigravity, Muse) gets the row while
 * the typed `/word` continues it — or holds two letters of it, as the
 * catalog's fallback matches. Nothing once a space is typed.
 */
export function withResumeRow(rows: readonly SlashSuggestion[], draft: string, description: string, limit = MAX_SUGGESTIONS): SlashSuggestion[] {
  const typed = draft.trimStart().toLowerCase();
  if (!typed.startsWith("/") || /\s/u.test(typed)) return [...rows];
  const at = rows.findIndex((row) => row.line.toLowerCase() === RESUME_COMMAND);
  if (at >= 0) return rows.map((row, index) => (index === at ? { ...row, description, args: true } : row));
  const bare = typed.slice(1);
  const continues = RESUME_COMMAND.startsWith(typed) || (bare.length >= 2 && RESUME_COMMAND.includes(bare));
  if (!continues || typed === RESUME_COMMAND) return [...rows];
  const own: SlashSuggestion = { line: RESUME_COMMAND, description, used: false, args: true };
  return rows.length < limit ? [...rows, own] : [...rows.slice(0, limit - 1), own];
}
