// Answering an asking agent from the Inbox (`docs/ui_redesign_plan.md`, step
// 3): what the activity row says it asks, and the one request that answers.
// The phone names the question and a button; the desktop types the keys.

import { api, type ActivityTab } from "./api";

export interface TabQuestion {
  text: string;
  /** The whole command a permission dialog asks to run. */
  command?: string;
  /** Empty: only the chat can answer. */
  options: string[];
  signature: string;
}

/** The row's question, or null: none sent (an older desktop), or not in the
 * shape this phone knows. */
export function questionOf(tab: ActivityTab): TabQuestion | null {
  const raw = (tab as ActivityTab & { question?: unknown }).question;
  if (!raw || typeof raw !== "object" || tab.agent_status !== "question") return null;
  const { text, command, options, signature } = raw as Record<string, unknown>;
  if (typeof text !== "string" || !text || typeof signature !== "string" || !signature) return null;
  if (!Array.isArray(options) || !options.every((option): option is string => typeof option === "string" && option !== "")) return null;
  if (command !== undefined && typeof command !== "string") return null;
  return { text, options, signature, ...(command ? { command } : {}) };
}

/** `POST /api/v1/tabs/{id}/answer`. `409 question_changed` once the session
 * shows something else or the question was answered already. */
export function answerQuestion(tabId: string, signature: string, option: number): Promise<unknown> {
  return api(`/api/v1/tabs/${encodeURIComponent(tabId)}/answer`, { method: "POST", body: JSON.stringify({ signature, option }) });
}
