import type { TranslationKey } from "../i18n";
import type { SessionTranscript } from "../../../mobile-web/src/api";
import type { TabEntry } from "../../stores/tabs";
import { storageKey } from "../brand";
import { projectIdOfScope } from "../terminal/ptyId";
import type { TranscriptTurn } from "../../../mobile-web/src/terminal/transcriptTurns";
import { workingElapsed } from "../../../mobile-web/src/terminal/subagents";

/**
 * The desktop agent pane's Reader: the phone's Focus Reader — the agent's
 * stored conversation as chat bubbles, read off the CLI's own transcript by
 * `agent_tab_transcript` (`services::agent_transcript`) — drawn over the
 * pane's terminal, which keeps running underneath. Optional per tab: the
 * terminal stays the default, and the last choice is remembered per agent
 * CLI, as the phone remembers its view.
 */

export type { SessionTranscript };

/** The CLIs whose conversation is offered as a chat: the ones verified
 * against their CLI (user, 2026-11-25), `agent_transcript::CHAT_AGENTS`'s
 * copy. Every other agent — Gemini among them — gets Terminal only. Mistral
 * (`vibe`) is on the list but has no transcript reader yet. */
const CHAT_AGENTS = new Set(["claude", "codex", "opencode", "copilot", "muse", "vibe", "agy", "cursor-agent"]);

/** Whether `agent`'s conversation may be shown as a chat (`CHAT_AGENTS`). */
export function chatAgent(agent: string): boolean {
  return CHAT_AGENTS.has(agent);
}

/** The chat CLIs whose transcript the backend reads (Mistral's is not read);
 * any other family answers `unsupported` there. The phone bridge reads the
 * same set (`MobileBridgeHost`). */
export const READER_AGENTS: ReadonlySet<string> = new Set(["claude", "codex", "opencode", "agy", "copilot", "muse", "cursor-agent"]);

/** The agents whose session is found by the tab's folder (and launch moment)
 * rather than by a launch id Tabtivity mints: they read with no `sessionId`. */
const FOLDER_AGENTS = new Set(["opencode", "agy", "muse"]);

/** Whether a Reader of `agent` can list the files its conversation changed:
 * Antigravity's and Muse's transcripts carry no tool results to diff. */
export function changesOffered(agent: string): boolean {
  return agent !== "agy" && agent !== "muse";
}

/** A local-model tab's driver (`list_local_drivers` id): the one it was
 * started with, or the one its saved launch line names — else OpenCode for a
 * tab whose `cmd` is `opencode`, the one driver that never goes through
 * `ollama launch` (a resumed tab whose launch line was not kept carries
 * neither field, and its Chat would read as unsupported). Empty for any
 * other tab, and for a local tab started before the driver was recorded. */
export function localTabDriver(tab: Pick<TabEntry, "kind" | "cmd" | "localDriver" | "localLaunch">): string {
  if (tab.kind !== "local_agent") return "";
  return tab.localDriver ?? tab.localLaunch?.driver ?? (tab.cmd === "opencode" ? "opencode" : "");
}

/** The agent whose transcript `tab` keeps, as `agent_tab_transcript` names
 * it: a local-model tab runs its driver through `ollama launch <driver>`, so
 * its `cmd` names no agent. Two drivers are readable there: OpenCode, found
 * by folder, and Claude Code once its tab has the key its line hands on
 * (`localSessionTail`, or `runtimeSessionTail` on another runtime) — a tab
 * opened before then has none. Codex's
 * transcript needs a launch id a local tab never mints. */
export function readerAgent(tab: Pick<TabEntry, "kind" | "cmd" | "localDriver" | "localLaunch" | "sessionId">): string {
  if (tab.kind !== "local_agent") return tab.cmd;
  const driver = localTabDriver(tab);
  if (driver === "opencode") return "opencode";
  // `ollama launch` hands the key on behind its `--`; a Claude Code on another
  // runtime is `claude` itself with `--session-id` (`runtimeSessionTail`).
  return driver === "claude" && (tab.cmd === "ollama" || tab.cmd === "claude") && tab.sessionId ? "claude" : "";
}

/** The agents whose transcript is read for a tab that runs on a remote
 * project's host, found there without the session hook (which records only
 * here) and copied over (`services::remote_transcript`): Claude by its
 * running sessions' records, Codex, Antigravity and Muse by what the tab's
 * process holds open in the host's `/proc`, Copilot by its sessions' `inuse`
 * locks and their process's environment, OpenCode as the newest session of
 * the tab's folder in a snapshot of the host's store. */
const HOST_READER_AGENTS = new Set(["claude", "codex", "agy", "muse", "copilot", "opencode"]);

/** Whether `tab` can be shown as a Reader: an agent tab whose CLI keeps a
 * transcript Tabtivity reads — a local-model tab only when OpenCode or a keyed
 * Claude Code drives it (`readerAgent`), a tab on a remote host (`onHost`)
 * only for `HOST_READER_AGENTS`. */
export function readerOffered(
  tab: Pick<TabEntry, "kind" | "cmd" | "localDriver" | "localLaunch" | "sessionId"> | undefined,
  onHost = false,
): boolean {
  if (!tab || (tab.kind !== "agent" && tab.kind !== "local_agent")) return false;
  const agent = readerAgent(tab);
  return (onHost ? HOST_READER_AGENTS : READER_AGENTS).has(agent);
}

/** How many turns a read asks for first, and how many more each "earlier". */
export const READER_STEP = 60;

/** Whether `tab` runs a model on this machine, so its conversation is read from
 * the scope's local-model home with the model's thinking and tool calls: a
 * local-model tab, and Tabby's OpenCode chat, which is a plain `agent` tab
 * whose launch says so (`assistant::AssistantCli::OpenCodeLocal`). */
export function readsLocalModel(tab: Pick<TabEntry, "kind"> & Partial<Pick<TabEntry, "assistant">>): boolean {
  return tab.kind === "local_agent" || tab.assistant?.cli === "opencode_local";
}

/** The `agent_tab_transcript` arguments for `tab` in `scope` — the phone
 * bridge's resolution: OpenCode's and Antigravity's session is the newest one
 * of the folder the tab runs in, begun since it launched unless it was restored with
 * `--continue`. Null for a tab with no session id yet (the agent's hook has
 * not recorded one): there is no transcript to name — except a local-model
 * OpenCode tab, which never gets one and is read by folder from the scope's
 * local-model home (`localModel`). `subagent` is the handle on one of its
 * `agent` entries, whose own conversation is read instead. `chat` is an
 * earlier conversation of the tab's folder picked in the Resume menu
 * (`lib/agents/agentChats`), read in place of the tab's own. `remoteHost` is
 * the host a remote project's tab runs on (`hostTabId`), whose conversation
 * the backend copies from there (`services::remote_transcript`). */
export function readerRequest(
  scope: string,
  tab: Pick<TabEntry, "kind" | "cmd" | "localDriver" | "localLaunch" | "sessionId" | "launchedAt" | "args" | "cwd"> &
    Partial<Pick<TabEntry, "hostModel" | "assistant">>,
  cwd: string | undefined,
  version: string | undefined,
  limit: number,
  subagent?: string,
  chat?: string,
  remoteHost?: string | null,
): Record<string, unknown> | null {
  const localModel = readsLocalModel(tab);
  if (!tab.sessionId && !localModel && !FOLDER_AGENTS.has(readerAgent(tab))) return null;
  return {
    agent: readerAgent(tab),
    projectId: projectIdOfScope(scope),
    tabDir: tab.cwd || cwd || null,
    since: tab.launchedAt && !tab.args?.includes("--continue") ? tab.launchedAt : null,
    sessionId: tab.sessionId ?? "",
    subagent: subagent ?? null,
    version: version ?? null,
    limit,
    localModel,
    chat: chat ?? null,
    remoteHost: remoteHost ?? null,
    // A tab on its machine's model server keeps its session in its own home
    // there (`-agent-home-local`): the backend reads below it.
    hostModel: tab.hostModel ? true : null,
  };
}

/** Why the stored session is not shown, for the Reader's empty state. */
export function readerReasonKey(transcript: SessionTranscript | null): TranslationKey {
  if (!transcript) return "terminal.reader.loading";
  switch (transcript.reason) {
    case "unsupported": return "terminal.reader.unsupported";
    case "no_session": return "terminal.reader.noSession";
    case "no_transcript": return "terminal.reader.missing";
    // A host OpenCode tab's first copy of the host's store is still running.
    case "syncing": return "terminal.reader.syncing";
    default: return "terminal.reader.unreadable";
  }
}

/** The prompts ↑ walks in the Reader's composer, oldest first — what ↑ does
 * in the CLI's own input box: the session's prompts as its transcript records
 * them, then any still showing as sending. A prompt sent twice in a row is
 * kept once, as a shell's history keeps it. */
export function composerHistory(
  entries: readonly { kind: string; text?: string }[],
  sending: readonly string[] = [],
): string[] {
  const history: string[] = [];
  const add = (text: string | undefined) => {
    const prompt = text?.trim();
    if (prompt && history[history.length - 1] !== prompt) history.push(prompt);
  };
  for (const entry of entries) if (entry.kind === "prompt") add(entry.text);
  for (const text of sending) add(text);
  return history;
}

/** Shortens `path` for the facts row: its last `keep` segments behind `…/`
 * (the whole path stays in the fact's tooltip). */
export function shortPath(path: string, keep = 2): string {
  const trimmed = path.replace(/[/\\]+$/u, "") || path;
  const parts = trimmed.split(/[/\\]/u).filter(Boolean);
  if (parts.length <= keep) return trimmed;
  return `…/${parts.slice(-keep).join("/")}`;
}

/** A fresh read merged over the last one: `unchanged` keeps what is shown. */
export function mergeTranscript(previous: SessionTranscript | null, next: SessionTranscript): SessionTranscript {
  return next.unchanged && previous ? previous : next;
}

const STORAGE_KEY = storageKey("agentReader.byAgent");
/** The one window-wide choice that briefly replaced the per-CLI one: a CLI
 * without its own choice yet starts from it. */
const SHARED_KEY = storageKey("agentReader.open");

function readChoices(): Record<string, boolean> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    return parsed && typeof parsed === "object" ? (parsed as Record<string, boolean>) : {};
  } catch {
    return {};
  }
}

/** The view the user last picked for this agent CLI's tabs: true for the
 * Reader. Unset (or unreadable storage) is the terminal. */
export function rememberedReader(agent: string): boolean {
  const chosen = readChoices()[agent];
  if (typeof chosen === "boolean") return chosen;
  try {
    return localStorage.getItem(SHARED_KEY) === "1";
  } catch {
    return false;
  }
}

/** Every CLI's remembered view, for the store's start. */
export function rememberedReaders(): Record<string, boolean> {
  return Object.fromEntries([...READER_AGENTS].map((agent) => [agent, rememberedReader(agent)]));
}

export function rememberReader(agent: string, on: boolean): void {
  try {
    const choices = readChoices();
    choices[agent] = on;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(choices));
  } catch {
    // A convenience only: without storage every tab opens on its terminal.
  }
}

/** The finished rule under a session's last turn, or null when the chat does
 * not end on a plain answer (a question, an interrupted turn, a command, a
 * subagent card). `took`: from the turn's prompt to that answer, when both
 * carry a stamp and the prompt is still in the turns shown. */
export function turnFinishedRule(turns: readonly TranscriptTurn[]): { took?: string } | null {
  const last = turns[turns.length - 1];
  if (!last || last.kind !== "answer" || last.command || last.questions || last.asking) return null;
  let prompt: TranscriptTurn | undefined;
  for (let i = turns.length - 2; i >= 0 && !prompt; i -= 1) {
    if (turns[i].kind === "prompt" && !turns[i].command) prompt = turns[i];
  }
  const end = last.stamp ? Date.parse(last.stamp) : NaN;
  const took = Number.isFinite(end) ? workingElapsed(prompt?.stamp, end) : undefined;
  return { took };
}
