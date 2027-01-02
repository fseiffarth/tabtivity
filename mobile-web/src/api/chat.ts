import type { CliOverviewRow } from "../../../shared/cliOverview";
import type { NextPromptAnswer, NextPromptPhase } from "../terminal/nextPrompt";
import { ApiError, REQUEST_TIMEOUT, api } from "./core";
import type { AgentStatus, TabWorktree } from "./rows";
import type { PhoneMarkupFile } from "./markup";

/** What one agent CLI answered when asked about its own quota. `raw` is the
 * panel as the CLI printed it — the sheet's Terminal half shows exactly that,
 * and `shared/usageReport.ts` is the only thing that parses it. */
export interface AgentUsagePanel { label: string; supported: boolean; raw?: string; error?: string; cached: boolean; readAt?: number }
/** Today's counters for the tab's project, at the grain the desktop records
 * them: `prompts` is this agent's, the other three are the project's — every
 * agent tab in it — which is what the sheet's wording says. */
export interface AgentTally { prompts: number; worked_s: number; decisions: number; done: number }
export interface AgentStatusReport {
  state: AgentStatus | "idle";
  label: string;
  agent?: string;
  project: string;
  today: AgentTally;
  usage: AgentUsagePanel;
}

/** Reading the usage panel may run the agent's CLI once on the desktop, which
 * is slower than any other control call — its own deadline, above the desktop's
 * (20s) and the CLI's (15s), so a slow answer arrives rather than being cut. */
const STATUS_TIMEOUT = 30_000;

/** `GET /api/v1/tabs/{id}/status` — the composer's status chip. `refresh` asks
 * the desktop to run the CLI again instead of answering from its short-lived
 * cache; the desktop applies its own floor to that, so holding the button down
 * cannot spawn a process per tap. */
export async function getAgentStatus(tabId: string, refresh = false): Promise<AgentStatusReport> {
  const query = refresh ? "?refresh=1" : "";
  const { report } = await api<{ report: AgentStatusReport }>(
    `/api/v1/tabs/${encodeURIComponent(tabId)}/status${query}`,
    undefined,
    STATUS_TIMEOUT,
  );
  return report;
}

/** A question the agent asked, as answered: its rows, the ones the answer
 * took marked, and the answer itself — absent when it was turned down. A
 * `blocking` entry's questions are still waiting, with no answer. */
export interface AskedQuestion {
  header?: string;
  question: string;
  /** Several rows may be ticked (Claude's `multiSelect`); absent when not. */
  multiSelect?: boolean;
  options?: {
    label: string;
    description?: string;
    /** The sample shown beside the row, line breaks kept (bounded by the
     * desktop). Preformatted text, never markdown. */
    preview?: string;
    chosen?: boolean;
  }[];
  answer?: string;
}

/** One turn of an agent tab's stored conversation, as the desktop reads it
 * off the CLI's own transcript (`services::agent_transcript`). An `agent`
 * entry is a subagent the agent spawned: `text` is what it was sent to do,
 * `role` its kind, and `subagent` the handle that reads its own conversation
 * (`getTranscript`) — absent until its CLI has recorded where that lives. */
/** What one tool call of a local-model turn came to: every field only where
 * the CLI's record says it. */
export interface StepFacts {
  /** How long it ran (ms). */
  ms?: number;
  /** The lines an edit or write added and removed. */
  added?: number;
  removed?: number;
  /** An edit or write that made a new file, where the CLI's record says so. */
  created?: boolean;
  /** A search's hits (matches, or the files a glob listed). */
  matches?: number;
  /** A shell call's exit code. */
  exit?: number;
  /** A to-do update: how many of how many are done. */
  done?: number;
  total?: number;
  /** A shell call's command line, one line, cut. */
  command?: string;
  /** A few lines it gave back: a shell's output tail, a search's first hits,
   * the error it ended in. */
  detail?: string;
  /** On the first step a read kept of a long run: the earlier calls of that
   * run it left out. */
  dropped?: number;
  /** On a step whose `detail` is not all it gave back: the CLI's call id the
   * desktop Chat reads the whole output by (`agent_tab_step_output`). Never
   * on the phone's reads. */
  full?: string;
  /** A message to another tab (`tabs_send`): where it went, `all` for every
   * tab, else the tab's label. */
  to?: string;
}

/** What `agent_tab_step_output` answers: a call's whole output, or its last
 * 512 KiB when `cut`. */
export interface StepOutput {
  text: string;
  cut: boolean;
}

export interface TranscriptEntry {
  /** `interrupted`: the user cut the turn off; `text` is the CLI's own words.
   * `thinking`: the model's reasoning where the CLI writes it out (a
   * local-model OpenCode tab, Claude, Codex's summaries), only in the chats'
   * read (`agent_tab_transcript`'s `thinking`), drawn folded.
   * `step`: one tool call of that same read — `role` the tool in OpenCode's
   * vocabulary (`read`, `edit`, `bash`, …), `text` what it worked on (a
   * project-relative path, a pattern, a shell call's description or first
   * command line — masked on the phone), `running`/`error` its state. */
  kind: "prompt" | "answer" | "agent" | "interrupted" | "thinking" | "step";
  text: string;
  /** On a slash-command `prompt`: what it left set, as the CLI confirmed it
   * (Claude's `/model` → `Fable 5.2`, `/effort` → `high`). */
  setting?: string;
  /** On the final `answer` of a Claude turn that ran on another model than the
   * turn before it (an API id): the quiet chip. Absent on every other entry,
   * and where a `/model` divider already says the switch. */
  model?: string;
  at?: string;
  cut?: boolean;
  subagent?: string;
  role?: string;
  /** On an `answer`: the plan put up for approval (Claude's `ExitPlanMode`). */
  plan?: boolean;
  /** On an `answer`: the agent's turn ended with it (Claude, Codex). */
  ended?: boolean;
  /** On an `answer`: the questions the agent asked (Claude's
   * `AskUserQuestion`), with the answers they got. One still waiting is the
   * last entry, marked `blocking`. `text` says the same plainly. */
  questions?: AskedQuestion[];
  /** On an `answer` with `questions`: still waiting for the reply — Codex's
   * async question, written when asked while the agent works on. */
  asking?: boolean;
  /** On an `answer` with `questions`: the agent is blocked on this question
   * on its own screen (Claude's `AskUserQuestion` call with no result yet).
   * The live card shows it, so the chat must leave the entry out; it is the
   * ordinary answered (or declined) card once the mark is gone. Not `asking`
   * (Codex's queue). */
  blocking?: boolean;
  /** On an `agent`: it has not reported back yet (Claude's spawn call has
   * no result in the transcript). On a `step`: the call has no result yet. */
  running?: boolean;
  /** On a `step`: the tool call ended in an error. */
  error?: boolean;
  /** On a `step`: what the call came to, where its store says
   * (`opencode_store::step_facts`); on the phone its command and detail come
   * masked (`mask_steps`). */
  step?: StepFacts;
  /** On an `agent`: it has reported back (Claude's spawn call has its
   * result, or — sent to the background — its task notification came).
   * Absent where the CLI's record does not say. */
  finished?: boolean;
  /** On an `agent`: it runs in the background (Claude's async launch), at
   * work while the session's own turn may be over. */
  background?: boolean;
  /** On an `agent`: a Claude `Workflow` run, not one subagent — its handle
   * opens the run's agents as entries, and nothing can be typed to it. */
  workflow?: boolean;
  /** On an `agent`: a helper the tab asked for (`tabs_helper`): a session of
   * another CLI or model that is no tab, read through its own CLI. It takes
   * words on the desktop only. */
  helper?: boolean;
  /** On a `helper`: its turn waits on the user's decision (its CLI's own hook
   * said so). Absent when it does not or its CLI reports no turn state. */
  decision?: boolean;
  /** On an `agent`: the linked worktree it works in (Claude's
   * `isolation: "worktree"`, or the one the session was in when it spawned
   * it); absent in the project folder's own checkout. */
  worktree?: TabWorktree;
  /** Phone-only, never on the wire: a prompt sent from here that the session
   * has not recorded yet (`terminal/pendingPrompts`), by its id — and whether
   * the link failed to deliver it, or is trying again. */
  pending?: number;
  failed?: boolean;
  retrying?: boolean;
  /** Phone-only: a pending prompt the desktop still holds, still editable. */
  held?: boolean;
  /** Phone-only: a pending prompt the desktop holds and has not typed yet —
   * it waits at the chat's end, below the agent at work. */
  queued?: boolean;
  /** Phone-only: when a pending prompt left this phone (its bubble's time;
   * `at` on it is only its place). */
  sentAt?: string;
}
export interface SessionTranscript {
  available: boolean;
  /** Why not, when unavailable: `unsupported`, `no_session`, `no_transcript`,
   * `no_subagent`, `read_failed`. */
  reason?: string;
  /** Hand back on the next read to be answered `unchanged`. */
  version?: string;
  unchanged?: boolean;
  entries: TranscriptEntry[];
  /** Earlier turns exist that this answer does not carry. */
  truncated: boolean;
  /** The `agent` entries of the subagents those earlier turns sent off,
   * oldest first (`withAgentsBefore`). */
  agentsBefore?: TranscriptEntry[];
  /** The prompt the oldest entry answers, when the entry limit left it out:
   * the Reader pins it over a turn that opens on its answers. */
  cutPrompt?: TranscriptEntry;
  /** How many of the session's subagents are at work right now, the ones
   * the answer leaves out included; absent at zero and on a CLI whose record
   * does not say (only Claude's does). */
  runningAgents?: number;
  /** The session's own usage figures, where its transcript records them
   *  (Codex's rollout does; Claude's does not). */
  usage?: SessionUsage;
  /** The model its newest record names, as an API id — a subagent's own. */
  model?: string;
  /** The reasoning effort its newest record names (`high`) — Claude's
   * answers and `/effort`, Codex's turn context. */
  effort?: string;
  /** The tokens its newest request carried (context plus answer), the count
   * Claude Code's own subagent row shows — read off a subagent's own file. */
  tokens?: number;
  /** The shells the agent is running now — Claude's `Bash` calls still
   * without a result, and background ones still running. The phone's API
   * masks each `command` and `description` (`services::mobile_control::shell_mask`). */
  shells?: RunningShell[];
  /** The other tool calls (not `Bash`: those are `shells`) the agent has made
   * since the last prompt that have no result yet, oldest first — a permission
   * dialog's subject while the agent waits on a decision. The phone's API
   * masks each `subject` (a path project-relative or its leaf, a URL its host
   * only, anything else dropped). */
  waitingTools?: WaitingTool[];
  /** Desktop Reader only (the phone's API strips it): every shell call the
   * read covers, running or done, oldest first — the Reader's Data tab lists
   * them. Bounded to the newest few hundred. */
  shellsRun?: RunningShell[];
  /** Desktop Reader only (the phone's API strips it): the newest `/context`
   * card Claude printed, colour codes stripped. */
  contextCard?: string;
  /** Desktop Reader only: the read named a watch id and the backend armed
   * it, so a change will be announced (`lib/agents/transcriptWatch`). */
  watched?: boolean;
}

/** A tool call with no result yet (`SessionTranscript.waitingTools`). */
export interface WaitingTool {
  /** The tool: `Edit`, `Write`, `WebFetch`, … */
  name: string;
  /** What it works on: a file path (`Edit`, `Write`, `MultiEdit`,
   * `NotebookEdit`) or a URL (`WebFetch`); absent for any other tool. */
  subject?: string;
  at?: string;
}

/** A shell command the agent started and is waiting on. The phone's API
 * sends a masked `command` (the tab's folders project-relative, other host
 * paths cut to their leaf, secrets hidden); the desktop's Reader sees it whole. */
export interface RunningShell {
  command: string;
  description?: string;
  at?: string;
  /** The command was cut at the desktop's bound. */
  cut?: boolean;
  /** Sent to the background: it can run on past the turn. */
  background?: boolean;
}

/** One rate-limit window of a stored session: percent used, and the reset in
 *  Unix seconds. */
export interface SessionUsageWindow { used: number; resetsAt?: number }
export interface SessionUsage {
  /** Percent of the context window left. */
  contextLeft?: number;
  session?: SessionUsageWindow;
  week?: SessionUsageWindow;
  /** The prompt cache the newest answer left (`agent_transcript::PromptCache`):
   *  when it came back, how long the provider keeps the cache, and the tokens
   *  the next message re-caches once that has run out. */
  cache?: { lastAtMs: number; ttlSecs: number; contextTokens: number };
}

/** `GET /api/v1/tabs/{id}/transcript` — the Focus view's stored-session feed.
 * `version` is what the last answer carried: while the transcript file has
 * not moved the desktop answers `unchanged` and no turns cross the link, which
 * is what makes polling it while the agent works affordable on cellular.
 * `subagent`, the handle on an `agent` entry, reads that subagent's own
 * conversation instead. */
export async function getTranscript(tabId: string, version?: string, limit?: number, signal?: AbortSignal, subagent?: string): Promise<SessionTranscript> {
  const query = new URLSearchParams();
  if (version) query.set("version", version);
  if (limit) query.set("limit", String(limit));
  if (subagent) query.set("subagent", subagent);
  const suffix = query.size > 0 ? `?${query}` : "";
  const { transcript } = await api<{ transcript: SessionTranscript }>(
    `/api/v1/tabs/${encodeURIComponent(tabId)}/transcript${suffix}`,
    { signal },
  );
  return transcript;
}

/** How long a `final` next-prompt request may take: a cold model run. */
const NEXT_PROMPT_TIMEOUT = 30_000;

/** `GET /api/v1/tabs/{id}/next-prompt` — the desktop's local model's guess at
 * the reader's next message for the tab's ended turn (`warm` feeds it the turn
 * so far while the agent works, answering no text). Plain text only: no turn
 * key, ids or paths cross. Every failure is a `status`; the route itself
 * failing is the caller's to catch. */
export async function getNextPrompt(tabId: string, phase: NextPromptPhase, signal?: AbortSignal): Promise<NextPromptAnswer> {
  return api<NextPromptAnswer>(
    `/api/v1/tabs/${encodeURIComponent(tabId)}/next-prompt?phase=${phase}`,
    { signal },
    phase === "final" ? NEXT_PROMPT_TIMEOUT : REQUEST_TIMEOUT,
  );
}

/** How long a completion may take: one short run, the turn already read. */
const COMPLETE_PROMPT_TIMEOUT = 20_000;

/** `POST /api/v1/tabs/{id}/next-prompt` — how `draft`, the prompt being
 * typed, goes on, by the desktop's local model: `text` is what to append.
 * The draft goes to the desktop's own Ollama and nowhere else. Every failure
 * is a `status`. */
export async function completePrompt(tabId: string, draft: string, signal?: AbortSignal): Promise<NextPromptAnswer> {
  return api<NextPromptAnswer>(
    `/api/v1/tabs/${encodeURIComponent(tabId)}/next-prompt`,
    { method: "POST", body: JSON.stringify({ draft }), signal },
    COMPLETE_PROMPT_TIMEOUT,
  );
}

/** One file the chat changed that git still lists as changed. `path` is
 * relative to its checkout; `worktree` names a linked worktree (or a box
 * member's folder) it is in, never by path. */
export interface UncommittedFile {
  path: string;
  status: "modified" | "added" | "deleted";
  worktree?: { label: string; branch?: string };
}
/** What the chat changed and has not committed: a floor — an edit made
 * through a shell command is not in the CLI's record. `available: false` for
 * a CLI whose edits are not read, a remote project, or git not answering. */
export interface ChatUncommitted {
  available: boolean;
  reason?: string;
  files: UncommittedFile[];
  total: number;
}

/** `GET /api/v1/tabs/{id}/uncommitted` — the Commit chip's count. A host
 * older than the route answers a bodiless 404: `null`, and the chip shows no
 * count. */
export async function getUncommitted(tabId: string, signal?: AbortSignal): Promise<ChatUncommitted | null> {
  try {
    return await api<ChatUncommitted>(`/api/v1/tabs/${encodeURIComponent(tabId)}/uncommitted`, { signal });
  } catch (reason) {
    if (reason instanceof ApiError && reason.status === 404 && reason.code === "request_failed") return null;
    throw reason;
  }
}

/** One file one call of the chat changed, as the diff its CLI recorded:
 * unified-diff hunks, each opened by its `@@` line. `path` (and `moved_to`)
 * is relative to its checkout; `worktree` names a linked worktree (or a box
 * member's folder) it is in, never by path. */
export interface ChatChange {
  path: string;
  worktree?: TabWorktree;
  kind: "edit" | "add" | "delete" | "write";
  diff: string;
  added: number;
  removed: number;
  at?: string;
  cut?: boolean;
  moved_to?: string;
  /** Recorded around a shell command, not by an editing tool: another
   * process's edit made meanwhile can be in it. */
  shell?: boolean;
  /** The shell command does not name the file: most likely another process's
   * edit. The Files list leaves it out; Diffs lists it. */
  unnamed?: boolean;
  /** The file as the library rows it now, to open it by; absent for one the
   * library would not list: deleted since, in a worktree, a box's. */
  file?: PhoneMarkupFile;
}
/** The Diffs view's feed. `outside` counts changes to files in no checkout
 * of the project (left out). `available: false` with `reason` — `files_off`
 * while the desktop's "Project files on the phone" switch is off. */
export interface ChatChanges {
  available: boolean;
  reason?: string;
  version?: string;
  unchanged?: boolean;
  changes: ChatChange[];
  truncated: boolean;
  outside?: number;
}

/** `GET /api/v1/tabs/{id}/changes` — the diffs the chat (or `subagent`'s
 * conversation) recorded; `version` as `getTranscript`'s. The route sits
 * behind the "Project files on the phone" switch: refused as `files_off`, it
 * answers unavailable with that reason; a host older than the route (a
 * bodiless 404) as `unsupported`. `filesOnly` asks for that many of the newest
 * changes with their diff text left out, for a list of the files alone. */
export async function getChanges(tabId: string, version?: string, subagent?: string, signal?: AbortSignal, filesOnly?: number): Promise<ChatChanges> {
  const query = new URLSearchParams();
  if (version) query.set("version", version);
  if (subagent) query.set("subagent", subagent);
  if (filesOnly) {
    query.set("files", "1");
    query.set("limit", String(filesOnly));
  }
  const suffix = query.size > 0 ? `?${query}` : "";
  try {
    const body = await api<Partial<ChatChanges>>(`/api/v1/tabs/${encodeURIComponent(tabId)}/changes${suffix}`, { signal });
    return { ...body, available: body.available === true, changes: body.changes ?? [], truncated: body.truncated === true };
  } catch (reason) {
    if (reason instanceof ApiError && reason.status === 404 && (reason.code === "files_off" || reason.code === "request_failed")) {
      return { available: false, reason: reason.code === "files_off" ? "files_off" : "unsupported", changes: [], truncated: false };
    }
    throw reason;
  }
}

/** `GET /api/v1/tabs/{id}/named-files` — the project files among `paths` (the
 * path-shaped words of the chat's answers), as the library rows them, each
 * with the words that named it; a path that names none is left out. Refused
 * while "Project files on the phone" is off. */
export async function describeNamedFiles(tabId: string, paths: readonly string[], signal?: AbortSignal): Promise<{ path: string; file: PhoneMarkupFile }[]> {
  const query = new URLSearchParams({ paths: paths.join("\n") });
  const { files } = await api<{ files?: { path: string; file: PhoneMarkupFile }[] }>(`/api/v1/tabs/${encodeURIComponent(tabId)}/named-files?${query}`, { signal });
  return Array.isArray(files) ? files : [];
}

/** `GET /api/v1/tabs/{id}/artifact` — the text of a document an Antigravity
 * chat linked from an answer (`target`, the link as written), read from that
 * chat's own folder on the desktop; null when it names none. Refused while
 * "Project files on the phone" is off. */
export async function getArtifact(tabId: string, target: string, signal?: AbortSignal): Promise<{ name: string; text: string } | null> {
  const query = new URLSearchParams({ target });
  try {
    const { artifact } = await api<{ artifact?: { name: string; text: string } }>(`/api/v1/tabs/${encodeURIComponent(tabId)}/artifact?${query}`, { signal });
    return artifact && typeof artifact.text === "string" ? artifact : null;
  } catch (reason) {
    if (reason instanceof ApiError && reason.code === "artifact_not_found") return null;
    throw reason;
  }
}

/** `GET /api/v1/clis` — the CLI overview: per agent CLI in use its plan and
 * usage windows, without the account. `desktop_available: false` means no
 * window answered, so Claude's panel (which runs the CLI) is missing.
 * `refresh` asks the window to read that panel again. */
export async function getCliOverview(refresh = false, signal?: AbortSignal): Promise<{ clis: CliOverviewRow[]; desktop_available: boolean }> {
  return api(`/api/v1/clis${refresh ? "?refresh=1" : ""}`, { signal }, STATUS_TIMEOUT);
}
