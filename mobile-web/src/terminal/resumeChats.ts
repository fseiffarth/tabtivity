// The phone Chat's `/resume` (docs/chat_resume_plan.md, Phone): the CLI's own
// resume command opens a picker drawn only on the desktop's terminal, which
// the phone's chat view cannot work, so the composer takes the command over —
// bare, it opens the resume sheet with the folder's earlier chats; with words,
// the desktop resolves them to one chat and resumes it, or the sheet opens
// filtered by them. Which line is a CLI's resume command is the desktop
// Reader's rule (`shared/resumeCommand`); this maps the phone's tab (it knows
// its CLI by label, never by command) onto it.

import { resumeCommandOf } from "../../../shared/resumeCommand";
import { agentFamily } from "./composer";
import { isMuseTab } from "./muse";

/** The tab `cmd` `resumeCommandOf` reads, by the phone's `agentFamily`. */
const RESUME_AGENTS: Record<string, string> = {
  claude: "claude",
  codex: "codex",
  opencode: "opencode",
  antigravity: "agy",
  copilot: "copilot",
  cursor: "cursor-agent",
};

/** The CLI the desktop resumes chats of for a tab labelled `agentLabel`
 * (its `cmd`), or `undefined` for one it resumes none of. */
export function resumeAgentOf(agentLabel: string | undefined): string | undefined {
  if (!agentLabel) return undefined;
  if (isMuseTab(agentLabel)) return "muse";
  return RESUME_AGENTS[agentFamily(agentLabel)];
}

/** What a composer line asks of the resume sheet: `null` when it is not the
 * tab's resume command (any other line, an agent without one); else the
 * words after it (`""` for a bare one) and the command as typed, for the
 * sheet's "send it to the CLI" row. */
export function resumeIntent(agentLabel: string | undefined, line: string): { query: string; line: string } | null {
  const agent = resumeAgentOf(agentLabel);
  if (!agent) return null;
  const query = resumeCommandOf(agent, line);
  return query === null ? null : { query, line: line.trim() };
}

/** Why the sheet lists no chats, by the sidecar's error code. */
export type ResumeRefusal = "offline" | "remote" | "unsupported" | "busy" | "gone" | "current" | "notReady" | "notShared" | "failed";

export function resumeRefusal(code: string): ResumeRefusal {
  switch (code) {
    case "desktop_unavailable": return "offline";
    case "remote_tab": case "tab_on_host": return "remote";
    case "chats_unsupported": case "agent_tab_required": return "unsupported";
    case "tab_busy": return "busy";
    case "chat_not_found": return "gone";
    case "chat_current": return "current";
    case "tab_not_ready": return "notReady";
    case "project_ineligible": case "project_not_found": return "notShared";
    default: return "failed";
  }
}

/** The `/` menu's `/resume` row: shared with the desktop Reader's composer. */
export { withResumeRow } from "../../../shared/resumeCommand";
