/** One agent tab's conversation on the phone: its status sheet, transcript and
 * next prompt, and the model of a Tabby chat. */
import { invoke } from "@tauri-apps/api/core";
import type { TabEntry } from "../../../stores/tabs";
import { hostTabId } from "../../../stores/tabs/tabLocation";
import { ASSISTANT_SCOPE, type AssistantLaunch, type AssistantModelRow, assistantCurrentModel, assistantModelRows, assistantOptions } from "../../../lib/assistant";
import { switchAssistantModel } from "../../../stores/assistantScope";
import { useSettingsStore } from "../../../stores/settings";
import { agentTabState } from "../../../stores/activity";
import { mobileUsageText, type AgentUsageReport } from "../../../lib/agents/agentUsage";
import { METRIC, agentLabel, agentPromptLeaf, sub } from "../../../lib/usageMetrics";
import { dayKey } from "../../../lib/usageRollup";
import { chatAgent, READER_AGENTS, readerAgent, readsLocalModel } from "../../../lib/agents/agentReader";
import { completePromptFor, localAgentWorking, nextPromptArgs } from "../../../lib/agents/nextPrompt";
import type { MobileAgentTally, MobileAgentStatus, MobileAgentTranscript, DesktopResponse } from "./protocol";
import { type MobileScope, mobileScope, scheduleTargetTab } from "./scope";
import { mobileAgentState } from "./agentFacts";

/** Today's UTC day key — the same bucket the desktop recap calls "today", so
 * the phone and the laptop never disagree about which figures they are showing. */
function todayTally(report: { days: Record<string, Record<string, number>> } | null, leaf: string): MobileAgentTally {
  const day = report?.days?.[dayKey(Date.now())] ?? {};
  return {
    prompts: day[sub(METRIC.AGENT_PROMPT, leaf)] ?? 0,
    // Worked seconds, decisions and finished turns are recorded per *project*,
    // not per agent — one number for every agent tab in it. Passed on at that
    // grain and labelled so on the phone, rather than being silently attributed
    // to the one agent the sheet happens to be about.
    worked_s: day[METRIC.AGENT_WORKED_S] ?? 0,
    decisions: day[METRIC.AGENT_DECISION] ?? 0,
    done: day[METRIC.AGENT_DONE] ?? 0,
  };
}

/**
 * The phone's status button on an agent tab: what the desktop already knows
 * about that session, plus what the agent's own CLI says about the account
 * behind it.
 *
 * The two halves have deliberately different sources. The state and the tally
 * are the desktop's own — the activity store's classification of the tab's
 * output, and the local rolling counters — and cost nothing to read. The usage
 * panel is the CLI's, read by running its print mode once (`agent_usage`);
 * that is why a `refresh` exists at all, and why an agent without a readable
 * panel comes back as `supported: false` rather than as an empty card.
 */
export async function agentStatusFor(
  projectId: string,
  tmuxSession: string,
  refresh: boolean,
): Promise<DesktopResponse> {
  const scope = mobileScope(projectId);
  if (!scope) {
    return { status: "error", code: "project_ineligible", message: "Project is not enabled for Mobile access" };
  }
  const tab = scheduleTargetTab(scope.id, tmuxSession);
  if (!tab) return { status: "error", code: "tab_not_found", message: "Agent tab is unavailable" };
  const state: MobileAgentStatus["state"] = mobileAgentState(`${scope.id}:${tab.key}`);
  const leaf = agentPromptLeaf(tab) ?? tab.cmd;
  // Neither read may take the sheet down with it: a usage run that fails still
  // leaves a status worth showing, and a stats file that will not load must not
  // hide the quota panel the reader opened this for.
  const [usage, summary] = await Promise.all([
    invoke<AgentUsageReport>("agent_usage", { agent: tab.cmd, refresh }).catch((error): AgentUsageReport => ({
      agent: tab.cmd,
      label: agentLabel(leaf),
      supported: false,
      error: String(error),
      code: "cli_failed",
      cached: false,
    })),
    invoke<{ days: Record<string, Record<string, number>> }>("usage_summary", {
      projectId: scope.id,
    }).catch(() => null),
  ]);
  const raw = mobileUsageText(usage.raw);
  return {
    status: "agent_status",
    report: {
      state,
      label: tab.label,
      agent: agentLabel(leaf),
      project: scope.name,
      today: todayTally(summary, leaf),
      usage: {
        label: usage.label,
        supported: usage.supported,
        // Path-bearing rows go, while the rest of the panel stays readable.
        raw,
        error: usage.raw && !raw
          ? "cli_output_withheld"
          : usage.code ?? (usage.error ? "cli_error" : undefined),
        cached: usage.cached,
        readAt: usage.readAt,
      },
    },
  };
}

/** A Tabby chat the phone's model chip may switch, with the models its CLI can
 * run (`assistantModelRows` — the desktop Tabby's model dropdown lists the same), or
 * the refusal to answer with. Any other tab's `/model` is its CLI's own. */
async function assistantChat(projectId: string, tmuxSession: string): Promise<
  | { scope: MobileScope; tab: TabEntry; launch: AssistantLaunch; rows: AssistantModelRow[]; models: string[] }
  | DesktopResponse
> {
  const scope = mobileScope(projectId);
  if (!scope) {
    return { status: "error", code: "project_ineligible", message: "Project is not enabled for Mobile access" };
  }
  const tab = scheduleTargetTab(scope.id, tmuxSession);
  if (!tab) return { status: "error", code: "tab_not_found", message: "Tab not found" };
  const launch = scope.id === ASSISTANT_SCOPE ? tab.assistant : undefined;
  if (!launch) return { status: "error", code: "not_assistant_chat", message: "Only a Tabby chat switches its model here" };
  const options = await assistantOptions().catch(() => null);
  if (!options) return { status: "error", code: "desktop_unavailable", message: "The model list could not be read" };
  const cli = options.clis.find((candidate) => candidate.id === launch.cli);
  // Only names a CLI would take as an argument leave this window, each with
  // the words Claude's picker gave it, bounded.
  const rows = (cli ? await assistantModelRows(cli, options) : [])
    .filter((row) => row.id.length <= 128 && SAFE_MODEL.test(row.id))
    .slice(0, 64)
    .map((row) => ({
      id: row.id,
      label: row.label.slice(0, 120),
      ...(row.description ? { description: row.description.slice(0, 240) } : {}),
    }));
  return { scope, tab, launch, rows, models: rows.map((row) => row.id) };
}

const SAFE_MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]*$/u;

/** The phone's model chip opened on a Tabby chat. */
export async function tabAssistantModels(projectId: string, tmuxSession: string): Promise<DesktopResponse> {
  const found = await assistantChat(projectId, tmuxSession);
  if ("status" in found) return found;
  const current = assistantCurrentModel(found.launch);
  return { status: "assistant_models", models: found.models, rows: found.rows, ...(current ? { current } : {}) };
}

/** The phone picked a model for a Tabby chat: the desktop Reader's pick
 * (`switchAssistantModel`), refused while the chat works as its chip is
 * disabled then — the restart would end the turn. */
export async function switchTabAssistantModel(projectId: string, tmuxSession: string, model: string): Promise<DesktopResponse> {
  const found = await assistantChat(projectId, tmuxSession);
  if ("status" in found) return found;
  if (!found.models.includes(model)) return { status: "error", code: "model_not_found", message: "That model is not offered any more" };
  if (assistantCurrentModel(found.launch) === model) return { status: "seen" };
  if (agentTabState(`${found.scope.id}:${found.tab.key}`) !== "idle") {
    return { status: "error", code: "tab_busy", message: "The chat is at work or waiting for an answer" };
  }
  // Reading the models can take Claude's picker seconds: Tabby may have been
  // switched off for the phone since.
  if (!mobileScope(projectId)) return { status: "error", code: "project_ineligible", message: "Project is not enabled for Mobile access" };
  if (!(await switchAssistantModel(found.tab.key, model))) {
    return { status: "error", code: "switch_failed", message: "The chat could not be switched" };
  }
  return { status: "seen" };
}

/**
 * The phone's local-model "what's next" for an agent tab, asked here so the
 * phone and this window's composer share one run per turn: the same
 * `agent_next_prompt` arguments the Reader sends (`nextPromptArgs`), so the
 * backend names both by one session and answers a turn once. A warm-up stands
 * aside while a local-model agent tab is in a turn, as the window's own do —
 * and so does `complete`, how the `draft` typed on the phone goes on
 * (`completePromptFor`, the window's own ask), which the window's switch
 * (`prompt_autocomplete`) turns off for the phone too.
 */
export async function agentNextPromptFor(projectId: string, tmuxSession: string, phase: string, draft?: string | null): Promise<DesktopResponse> {
  const scope = mobileScope(projectId);
  if (!scope) {
    return { status: "error", code: "project_ineligible", message: "Project is not enabled for Mobile access" };
  }
  const tab = scheduleTargetTab(scope.id, tmuxSession);
  if (!tab) return { status: "error", code: "tab_not_found", message: "Agent tab is unavailable" };
  if (phase === "complete") {
    if (!draft) return { status: "agent_next_prompt", text: null, outcome: "skipped" };
    if (useSettingsStore.getState().settings?.prompt_autocomplete === false) return { status: "agent_next_prompt", text: null, outcome: "unavailable" };
    const answer = await completePromptFor(scope.id, tab, scope.cwd, hostTabId(tab, scope.project), draft);
    return { status: "agent_next_prompt", text: answer?.text ?? null, outcome: answer?.status ?? "unavailable", model: answer?.model ?? null };
  }
  if (phase !== "warm" && phase !== "final") return { status: "agent_next_prompt", text: null, outcome: "unavailable" };
  if (phase === "warm" && (tab.kind === "local_agent" || localAgentWorking())) {
    return { status: "agent_next_prompt", text: null, outcome: "skipped" };
  }
  const args = nextPromptArgs(scope.id, tab, scope.cwd, hostTabId(tab, scope.project), phase);
  if (!args) return { status: "agent_next_prompt", text: null, outcome: "skipped" };
  const answer = await invoke<{ text: string | null; status: string; model?: string | null }>("agent_next_prompt", args).catch(() => null);
  return { status: "agent_next_prompt", text: answer?.text ?? null, outcome: answer?.status ?? "unavailable", model: answer?.model ?? null };
}

/** A tab's stored conversation as the bridge reads it, for the phone's Chat
 * and for what an asking tab waits on (`./answer`). */
export async function storedTranscript<T = MobileAgentTranscript>(
  scope: MobileScope,
  tab: TabEntry,
  read: { subagent?: string | null; version?: string | null; limit?: number | null; thinking?: boolean },
): Promise<T> {
  return invoke<T>("agent_tab_transcript", {
    // A local-model tab's `cmd` is its launcher; only an OpenCode driver has a
    // transcript to read (`readerAgent`).
    agent: readerAgent(tab),
    projectId: scope.id,
    // OpenCode records no session id Tabtivity can follow; its session is the
    // newest one of the folder the tab runs in — for a tab opened fresh rather
    // than restored with `--continue`, the newest one begun since it launched,
    // so a new tab is a new chat and not the folder's last conversation.
    tabDir: tab.cwd || scope.cwd,
    since: tab.launchedAt && !tab.args?.some((arg) => ["--continue", "--resume", "-c", "-r"].includes(arg)) ? tab.launchedAt : null,
    sessionId: tab.sessionId ?? "",
    // A local-model tab's agent runs in the scope's local-model home.
    localModel: readsLocalModel(tab),
    // A tab on a remote project's host keeps its conversation there.
    remoteHost: hostTabId(tab, scope.project),
    // ...below its own home there when it runs on the host's model server.
    hostModel: tab.hostModel ? true : null,
    ...read,
  }).catch(() => ({ available: false, reason: "read_failed", entries: [], truncated: false }) as T);
}

/**
 * The phone's Focus view on an agent tab: the conversation as the agent's own
 * transcript records it, read by the backend (`agent_tab_transcript`,
 * `services::agent_transcript`) for the tab's launch id — the same resolution
 * the Agents view's model tag and last-prompt line use, live id first. A tab
 * with no session id (an agent Tabtivity does not resume) has no transcript to
 * name, and says so rather than answering with somebody else's. `subagent`
 * is the handle on one of its `agent` entries, read instead.
 */
export async function agentTranscriptFor(
  projectId: string,
  tmuxSession: string,
  subagent: string | null | undefined,
  version: string | null | undefined,
  limit: number | null | undefined,
): Promise<DesktopResponse> {
  const scope = mobileScope(projectId);
  if (!scope) {
    return { status: "error", code: "project_ineligible", message: "Project is not enabled for Mobile access" };
  }
  const tab = scheduleTargetTab(scope.id, tmuxSession);
  if (!tab) return { status: "error", code: "tab_not_found", message: "Agent tab is unavailable" };
  // A local-model tab's `cmd` is its launcher; only an OpenCode driver has a
  // transcript to read (`readerAgent`).
  const agent = readerAgent(tab);
  // A CLI off the chat list has no Chat on the phone either, whatever its
  // store holds (`chatAgent`).
  if (!chatAgent(agent)) {
    return { status: "agent_transcript", transcript: { available: false, reason: "unsupported", entries: [], truncated: false } };
  }
  if (!tab.sessionId && !["opencode", "agy", "muse"].includes(agent)) {
    // Two different answers for the phone: a family whose transcript is
    // never read (the backend's `unsupported`, decided by the same list) hands
    // Focus to the terminal; a tab that has no session id *yet* — every tab
    // the phone just created, until the agent's hook records one — keeps
    // Focus on its loading row until the session reads.
    const reason = READER_AGENTS.has(agent) ? "no_session" : "unsupported";
    return { status: "agent_transcript", transcript: { available: false, reason, entries: [], truncated: false } };
  }
  const transcript = await storedTranscript<MobileAgentTranscript>(scope, tab, {
    subagent: subagent ?? null,
    version: version ?? null,
    limit: limit ?? null,
    // Its tool calls and written-out reasoning too, as the desktop Chat
    // shows them: one work block per turn, whichever CLI.
    thinking: true,
  });
  return { status: "agent_transcript", transcript };
}
