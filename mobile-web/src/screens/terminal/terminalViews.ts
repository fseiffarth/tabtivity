// Which view a tab opens in on the phone, and why its chat cannot be shown.
import { type TranslationKey } from "../../../../src/lib/i18n";
import { type SessionTranscript, type TabRow } from "../../api";
import { readTerminalView, type TerminalViewChoice } from "../../prefs";

/** The stored preference key for a tab: the agent behind it, or the shell. */
export function viewAgentOf(tab: TabRow): string {
  return tab.kind === "agent" ? (tab.agent_label ?? "agent") : "shell";
}

/** The view a tab opens in: the reader's last choice for its agent, else Focus
 * on an agent tab — the stored session is the one reading of it that holds
 * whole turns — and Terminal on a shell. Focus hands over to Terminal once the
 * agent turns out to have no stored session to read (`unsupported`). */
export function initialView(tab: TabRow): TerminalViewChoice {
  if (tab.no_chat) return "terminal";
  return readTerminalView(viewAgentOf(tab)) ?? (tab.kind === "agent" ? "focus" : "terminal");
}

/** Why an agent tab's stored session is not shown: the chat's own row, and
 * the dimmed Chat entry of an agent with none. */
export function noSessionReason(transcript: SessionTranscript | null): TranslationKey {
  if (!transcript) return "mobile.focus.sessionLoading";
  switch (transcript.reason) {
    case "unsupported": return "mobile.focus.sessionUnsupported";
    case "no_session": return "mobile.focus.sessionNoId";
    case "no_transcript": return "mobile.focus.sessionMissing";
    default: return "mobile.focus.sessionUnreadable";
  }
}
