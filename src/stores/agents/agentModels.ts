import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";
import { screenModelTag, shortModelName, textScreenModelTag, textScreenModeMarks, transcriptModelTag, type AgentModeMarks } from "../../lib/agents/agentModel";
import { isClaudeCommand } from "../../lib/terminal/terminalControl";
import { isAntigravityTab } from "../../../mobile-web/src/terminal/antigravity";
import { envName } from "../../lib/brand";
import { AGENT_ITEMS } from "../../lib/tabs/newTabItems";
import { agentCliRowOf } from "../../lib/agents/autoTabName";
import { READER_AGENTS, READER_STEP, readerAgent, readerRequest } from "../../lib/agents/agentReader";
import { ASSISTANT_SCOPE } from "../../lib/assistant";
import { adoptTranscriptPrompts, adoptTypedPrompt, type TranscriptPrompt } from "../../lib/agents/prompt/adopt";
import { lastPromptEcho } from "../../lib/agents/prompt/echo";
import { terminalFor } from "../../lib/terminal/terminalRegistry";
import { splitPtyId, projectIdOfScope } from "../../lib/terminal/ptyId";
import { useActivityStore } from "../activity";
import { isDetachedWindow } from "../detachedContext";
import { useProjectsStore } from "../projects";
import { useTabsStore, type TabEntry } from "../tabs";
import { hostTabId } from "../tabs/tabLocation";
import type { SessionTranscript } from "../../../mobile-web/src/api";
import { resolveProjectDirectory } from "../../types";

/**
 * Which model each agent tab last answered with, and the last prompt it was
 * given, keyed by composed PTY id.
 *
 * The backend reads both from the agent's own transcript (`agent_tab_model` /
 * `agent_tab_last_prompt`, `services::agent_session`) — the CLIs tell their
 * hooks nothing about the model, Tabtivity passes no model flag, and a prompt
 * typed into the terminal never passes through Tabtivity as a prompt (keystrokes
 * reach the PTY, the TUI's input box edits them, only the agent knows what was
 * submitted), so the transcript is the one honest source for both. An agent
 * whose transcript Tabtivity cannot read (Gemini, Qwen, Codex on a release that
 * keeps no messages) falls back to the prompt echoed on the pane's own screen
 * (`lib/agents/prompt/echo`) — the same parse the phone's Focus chat does. They
 * are re-read whenever a tab starts a turn (the activity store's `busyByTab` edge
 * — a prompt was just submitted) and whenever it finishes one (`lastDoneByTab`
 * — the only moment the model can change), and on demand from the views that
 * show them, throttled so a 30-second tick and a 5-second phone poll cost one
 * tail read between them. A prompt that *changed* at a turn's start was
 * submitted by a route Tabtivity did not see — typed into the terminal — and is
 * adopted into the prompt history (`lib/agents/prompt/adopt`), which is what the
 * prompt chart draws; one Tabtivity sent itself is already there and is not
 * recorded twice.
 */
const REFRESH_FLOOR_MS = 10_000;
const askedAt: Record<string, number> = {};
/** The live screen is one local `tmux capture-pane`, cheap enough to follow a
 * 5-second phone poll without skipping one. */
const SCREEN_FLOOR_MS = 2_000;
const screenAskedAt: Record<string, number> = {};

/** The floor is module state, so resetting the store between two tests still
 * leaves the next read of a tab refused. */
export function clearAgentModelFloorForTest(): void {
  for (const key of Object.keys(askedAt)) delete askedAt[key];
  for (const key of Object.keys(screenAskedAt)) delete screenAskedAt[key];
}

interface AgentModelsStore {
  /** Composed PTY id → display label (`lib/agents/agentModel.shortModelName`). Absent
   *  when the transcript names no model yet or the agent keeps none. What the
   *  views show is `agentTabModelTag` below, which puts the pane's own status
   *  line in front of this. */
  byTab: Record<string, string>;
  /** Composed PTY id → the last prompt the tab was given, one cleaned line,
   *  however it was submitted. Absent when the transcript holds none Tabtivity
   *  can read. */
  promptByTab: Record<string, string>;
  /** Composed PTY id → the same tail the prompt above is the end of, oldest
   *  first, each with the transcript's own time. The phone's project overview
   *  draws the whole list under an agent card, so it is kept rather than
   *  reduced to its last entry — and it comes from the read that already
   *  happens, not a second one. Absent for an agent whose transcript Tabtivity
   *  cannot read: the screen-echo fallback yields one line with no time, which
   *  belongs in `promptByTab` alone. A tab whose Chat transcript is read
   *  instead (`readsChatPrompts`: OpenCode, a local-model tab, …) gets its
   *  tail from that read (`adoptChatPrompts`), which is what names it. */
  recentByTab: Record<string, TranscriptPrompt[]>;
  /** Composed PTY id → the model tag last read off the tab's *live* tmux pane
   *  (`local_tmux_screen`). A hidden pane's xterm stops receiving output, so
   *  its buffer can show a model the session switched away from long ago; tmux
   *  always has the current screen. Sticky: a screen with no readable status
   *  line (a dialog up, the `/model` picker open) keeps the last reading
   *  rather than dropping the tag back to the transcript's older answer. Gone
   *  only when the session is. */
  screenByTab: Record<string, string>;
  /** Composed PTY id → the plan / goal marks last read off the tab's screen —
   *  the live tmux pane here, the shown xterm through `noteModes` (the tab
   *  strip reads the tab in front every couple of seconds, which is where a
   *  Shift+Tab lands). Sticky like `screenByTab`: an unreadable screen keeps
   *  the last reading. Absent until a screen was read. */
  modeByTab: Record<string, AgentModeMarks>;
  /** Composed PTY id → whether the session is pursuing a `/goal`, per its own
   *  record (`agent_tab_goal`: Claude's transcript, Codex's goal store) — the
   *  same answer whatever the CLI's footer looks like, so it outranks the goal
   *  in `modeByTab` (`tabModeMarks`). Absent for a CLI that keeps no record. */
  goalByTab: Record<string, boolean>;
  /** Composed PTY id → the title Antigravity generated for the tab's
   *  conversation (`agent_tab_title`, from its status line's payload), one
   *  clean line; what names the tab while it holds its automatic name
   *  (`autoTabNames`). Absent for every other CLI and until one is generated. */
  titleByTab: Record<string, string>;
  /** Record a reading of one tab's marks, when it differs from the last. */
  noteModes: (ptyId: string, marks: AgentModeMarks) => void;
  /** Re-read one tab's model off its live tmux screen, throttled unless
   *  `force`. A no-op for a tab with no local tmux session. */
  refreshScreen: (scope: string, tab: TabEntry, force?: boolean) => Promise<void>;
  /** Re-read one tab's model and last prompt. `force` skips the throttle (a
   *  turn just started or ended); `turnStarted` says the read is the one at a
   *  turn's start, where a changed prompt is a typed one to adopt. */
  refresh: (scope: string, tab: TabEntry, force?: boolean, turnStarted?: boolean) => Promise<void>;
}

/** The PLAN / GOAL marks one agent tab wears, on the tab strip and the phone's
 * cards alike: the footer's reading, with the goal taken from the session's
 * own record wherever the CLI keeps one. `undefined` while neither has been read. */
export function tabModeMarks(
  state: Pick<AgentModelsStore, "modeByTab" | "goalByTab">,
  ptyId: string,
): AgentModeMarks | undefined {
  const screen = state.modeByTab[ptyId];
  const goal = state.goalByTab[ptyId];
  if (goal === undefined) return screen;
  return { plan: screen?.plan ?? false, goal };
}

/** A CLI that names its conversations itself and tells Tabtivity the name
 *  (Antigravity's status line): its tab's `titleByTab` is read. */
export function hasGeneratedTitle(tab: Pick<TabEntry, "kind" | "cmd">): boolean {
  return tab.kind === "agent" && tab.cmd === "agy";
}

export function isModelTaggedTab(tab: TabEntry): boolean {
  return (tab.kind === "agent" || tab.kind === "local_agent") && !!tab.sessionId;
}

/** The CLI's own name for the agent a tab runs — what the shared screen
 * parsers scope their family rules by (OpenCode's mini frame, Antigravity's
 * footer). The registry's label for the binary — a local-model tab's driver,
 * since its `cmd` may be the `ollama` launcher — or the tab's own name for a
 * custom command the registry has never heard of, which is the rule the
 * sidecar publishes to the phone as `agent_label` (`discovery::agent_label_of`)
 * — so both sides read one screen the same way, and a renamed or task-named
 * local tab still reads as its CLI. */
export function agentTabLabel(tab: TabEntry): string {
  return agentCliRowOf(tab)?.label ?? AGENT_ITEMS.find((item) => item.cmd === tab.cmd)?.label ?? tab.label;
}

/**
 * The model tag one agent tab wears, for every surface that shows one: the
 * Agents view here and the phone's tab cards through the mobile bridge.
 *
 * The session's own status line comes first — the model in the words the
 * session prints, with the reasoning effort beside it where it prints one
 * (`lib/agents/agentModel.screenModelTag`), which is exactly what the phone's
 * Focus chip reads off the same screen. The live tmux pane (`screenByTab`)
 * is read before this window's xterm: a hidden pane's xterm is fed nothing
 * until it is shown again, so its screen is whatever it was when the tab was
 * last looked at — a session switched to Sonnet since then still said Opus
 * there. The xterm answers for a tab with no local tmux session, and until
 * the first capture lands. Behind both stands `byTab`, the transcript's model
 * id shortened: the transcript names the model of the last *answer*, so a
 * `/model` switch is invisible there until the next one, and it names it as an
 * API id rather than in the session's own words.
 *
 * Read at display time rather than stored: the screen can change without a
 * turn, which is precisely the case the transcript misses, and both callers
 * re-render (or re-poll) often enough to follow it.
 *
 * A local-model tab whose session names no model says the one it was started
 * on.
 */
export function agentTabModelTag(
  scope: string,
  tab: TabEntry,
  byTab: Record<string, string>,
  screenByTab: Record<string, string> = {},
): string | undefined {
  const ptyId = `${scope}:${tab.key}`;
  // A local-model tab drives one Ollama id (`qwen4:latest`): a reading that is
  // a sentence — another session's prompt or title the screen parser took for
  // the model row — is not a model, and the id it was started on stands.
  const local = tab.kind === "local_agent";
  const usable = (tag: string | undefined) => (tag && (!local || LOCAL_MODEL_ID.test(tag)) ? tag : undefined);
  const live = usable(screenByTab[ptyId]);
  if (live) return live;
  const term = terminalFor(ptyId);
  const shown = usable(term ? screenModelTag(term.buffer.active, agentTabLabel(tab)) : undefined);
  if (shown) return shown;
  // Claude's slug is put in the screen's words, so a tag reads the same
  // whichever source answered.
  const read = byTab[ptyId];
  const tagged = read && usable(transcriptModelTag(read, isClaudeCommand(tab.cmd) ? "claude" : isAntigravityTab(agentTabLabel(tab)) ? "antigravity" : undefined));
  if (tagged) return tagged;
  return local ? tab.env?.[envName("LOCAL_MODEL")] : undefined;
}

/** What a local model's id looks like: one word of letters, digits and
 *  `. _ : / @ + -`, never a phrase. */
const LOCAL_MODEL_ID = /^[\w.:/@+-]{1,96}$/;

/** `agentTabModelTag` for a component, woken only by this tab's own readings:
 * the maps are replaced whole, so a subscription to one would re-render on
 * every other tab's turn too. */
export function useAgentTabModelTag(scope: string, tab: TabEntry | undefined): string | undefined {
  const ptyId = tab ? `${scope}:${tab.key}` : "";
  useAgentModelsStore((state) => state.byTab[ptyId]);
  useAgentModelsStore((state) => state.screenByTab[ptyId]);
  if (!tab) return undefined;
  const { byTab, screenByTab } = useAgentModelsStore.getState();
  return agentTabModelTag(scope, tab, byTab, screenByTab);
}

/** `map` with `key` set to `value`, or dropped when there is none — the same
 * object when that changes nothing, so its subscribers are not woken. */
function withEntry<T>(
  map: Record<string, T>,
  key: string,
  value: T | undefined,
  same: (a: T | undefined, b: T | undefined) => boolean = Object.is,
): Record<string, T> {
  if (same(map[key], value)) return map;
  const next = { ...map };
  if (value === undefined) delete next[key];
  else next[key] = value;
  return next;
}

/** Prompts only ever arrive at the end of the tail (and fall off its front),
 * so length plus the newest entry settles whether a read brought news. */
function sameRecent(a: TranscriptPrompt[] | undefined, b: TranscriptPrompt[] | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  const left = a[a.length - 1];
  const right = b[b.length - 1];
  return !left || !right || (left.text === right.text && left.at === right.at);
}

export const useAgentModelsStore = create<AgentModelsStore>((set, get) => ({
  byTab: {},
  promptByTab: {},
  recentByTab: {},
  screenByTab: {},
  modeByTab: {},
  goalByTab: {},
  titleByTab: {},
  noteModes: (ptyId, marks) => {
    const known = get().modeByTab[ptyId];
    if (known && known.plan === marks.plan && known.goal === marks.goal) return;
    set((state) => ({ modeByTab: { ...state.modeByTab, [ptyId]: marks } }));
  },
  refreshScreen: async (scope, tab, force = false) => {
    if (!isModelTaggedTab(tab) || !tab.tmuxSession) return;
    const ptyId = `${scope}:${tab.key}`;
    const now = Date.now();
    const asked = screenAskedAt[ptyId];
    if (!force && asked !== undefined && now - asked < SCREEN_FLOOR_MS) return;
    screenAskedAt[ptyId] = now;
    const screen = await invoke<string | null>("local_tmux_screen", { session: tab.tmuxSession }).catch(() => null);
    const known = get().screenByTab[ptyId];
    if (typeof screen !== "string") {
      // No session here (a remote tab, one that exited, a backend without the
      // command): nothing to stand in front of the xterm and the transcript.
      if (known !== undefined || get().modeByTab[ptyId] !== undefined) {
        set((state) => {
          const screenByTab = { ...state.screenByTab };
          delete screenByTab[ptyId];
          const modeByTab = { ...state.modeByTab };
          delete modeByTab[ptyId];
          return { screenByTab, modeByTab };
        });
      }
      return;
    }
    const marks = textScreenModeMarks(screen, agentTabLabel(tab));
    if (marks) get().noteModes(ptyId, marks);
    const tag = textScreenModelTag(screen, agentTabLabel(tab));
    if (!tag || tag === known) return;
    set((state) => ({ screenByTab: { ...state.screenByTab, [ptyId]: tag } }));
  },
  refresh: async (scope, tab, force = false, turnStarted = false) => {
    if (!isModelTaggedTab(tab)) return;
    const ptyId = `${scope}:${tab.key}`;
    const now = Date.now();
    const asked = askedAt[ptyId];
    if (!force && asked !== undefined && now - asked < REFRESH_FLOOR_MS) return;
    askedAt[ptyId] = now;
    const projectId = projectIdOfScope(scope);
    const args = { agent: tab.cmd, projectId, sessionId: tab.sessionId };
    // A tab on a remote project's host keeps its transcript there; the backend
    // reads its copy of it (`services::remote_transcript`).
    const project = projectId ? useProjectsStore.getState().projects.find((entry) => entry.id === projectId) : undefined;
    // A tab on its machine's model server keeps it in its own home there.
    const tailArgs = {
      ...args,
      remoteHost: tab.kind === "agent" ? hostTabId(tab, project) : null,
      hostModel: tab.kind === "agent" && tab.hostModel ? true : null,
    };
    // Reads of the same tail; a failure of one must not cost the others.
    const [model, recent, goal, generated] = await Promise.all([
      invoke("agent_tab_model", tailArgs).catch(() => null),
      invoke("agent_tab_recent_prompts", tailArgs).catch(() => null),
      invoke("agent_tab_goal", args).catch(() => null),
      // Antigravity only, and only its local tabs: the title sits in a record
      // its status line leaves on this machine.
      hasGeneratedTitle(tab) && !tailArgs.remoteHost ? invoke("agent_tab_title", args).catch(() => null) : null,
    ]);
    const title = typeof generated === "string" && generated.trim() ? generated.trim() : undefined;
    if (get().titleByTab[ptyId] !== title) {
      set((state) => ({ titleByTab: withEntry(state.titleByTab, ptyId, title) }));
    }
    if (typeof goal === "boolean" ? get().goalByTab[ptyId] !== goal : ptyId in get().goalByTab) {
      set((state) => {
        const goalByTab = { ...state.goalByTab };
        if (typeof goal === "boolean") goalByTab[ptyId] = goal;
        else delete goalByTab[ptyId];
        return { goalByTab };
      });
    }
    // A backend predating the recent-prompts read answers with a rejection;
    // then the last prompt alone is read, and adopted the old way below. An
    // empty list still asks for the last prompt: one whose record carries no
    // timestamp is not in the timed list, and the line beside the tab still
    // has something to say.
    const timed = Array.isArray(recent) ? (recent as TranscriptPrompt[]) : null;
    const prompt = timed?.length
      ? timed[timed.length - 1].text
      : await invoke("agent_tab_last_prompt", tailArgs).catch(() => null);
    const label = typeof model === "string" && model.trim() ? shortModelName(model) : "";
    let text = typeof prompt === "string" ? prompt.trim() : "";
    if (!text) {
      const term = terminalFor(ptyId);
      if (term) text = lastPromptEcho(term.buffer.active, agentTabLabel(tab)) ?? "";
    }
    // One window records: a popout's own copy of this store sees the same
    // edge, and the history's dedupe is only against rows already written.
    // With timestamps every missing prompt is adopted at its own time —
    // messages sent mid-turn and the first prompt after a launch included.
    if (timed?.length && !isDetachedWindow()) void adoptTranscriptPrompts(scope, tab, timed);
    const known = get().promptByTab[ptyId];
    const knownRecent = get().recentByTab[ptyId];
    // A backend predating the recent-prompts read (`timed === null`) leaves the
    // list as it stands rather than clearing it: it has nothing to say about
    // the tail, and an empty list would be read as "nothing was ever asked".
    // Nor does an empty read for a tab whose tail comes off its Chat
    // transcript (`adoptChatPrompts`): this read never sees its prompts.
    const nextRecent = timed?.length || !readsChatPrompts(tab) ? timed ?? knownRecent : knownRecent;
    if (
      (get().byTab[ptyId] ?? "") === label
      && (known ?? "") === text
      && sameRecent(knownRecent, nextRecent)
    ) return;
    // Without them, a prompt this store had never read (first read of a
    // restored tab) is a baseline, not news: only a change from a known one
    // is a submission.
    if (!timed && turnStarted && text && known !== undefined && known !== text && !isDetachedWindow()) void adoptTypedPrompt(scope, tab, text);
    // Only what changed gets a new map: a new prompt must not wake the model's readers.
    set((state) => ({
      byTab: withEntry(state.byTab, ptyId, label || undefined),
      promptByTab: withEntry(state.promptByTab, ptyId, text || undefined),
      recentByTab: withEntry(state.recentByTab, ptyId, nextRecent?.length ? nextRecent : undefined, sameRecent),
    }));
  },
}));

/** How long after a turn ends an Antigravity tab with no title yet is read
 *  once more: the title is generated after the answer, a moment after `Stop`. */
const TITLE_RECHECK_MS = 5_000;

/** How long after a tab turns busy the transcript is read a second time: the
 * agent writes the prompt before its first output, but the two are separate
 * writers, and a read that lands between them must not lose the prompt. */
const TURN_START_RECHECK_MS = 2_500;

function refreshTab(ptyId: string, turnStarted = false): void {
  const parts = splitPtyId(ptyId);
  const tab = parts && useTabsStore.getState().tabsByScope[parts.scope]?.find((entry) => entry.key === parts.key);
  if (!tab) return;
  const store = useAgentModelsStore.getState();
  void store.refresh(parts.scope, tab, true, turnStarted);
  void store.refreshScreen(parts.scope, tab, true);
}

/** The launch commands `agent_tab_recent_prompts` reads; `refresh` adopts theirs. */
const TIMED_PROMPT_CMDS: ReadonlySet<string> = new Set(["claude", "codex", "copilot"]);

/** The longest prompt tail kept for a tab (the backend's `MAX_RECENT_PROMPTS`). */
const MAX_RECENT_PROMPTS = 20;

/** Whether `tab`'s prompts come off the transcript its Chat shows
 *  (`adoptChatPrompts`) rather than `agent_tab_recent_prompts`. */
function readsChatPrompts(tab: Pick<TabEntry, "kind" | "cmd" | "localDriver" | "localLaunch" | "sessionId">): boolean {
  return (tab.kind === "agent" || tab.kind === "local_agent") && !TIMED_PROMPT_CMDS.has(tab.cmd) && READER_AGENTS.has(readerAgent(tab));
}

/** Adopt the prompts of a tab `refresh` has no timed ones for — a local-model
 * tab (its OpenCode has no session id, its Claude Code runs as `ollama`),
 * OpenCode, Antigravity, Muse, Cursor — off the transcript its Chat shows.
 * Without it a prompt sent from the desktop never reaches the history, and its
 * bubble gets no origin mark (`lib/agents/prompt/origin`). The same prompts
 * are the tab's `recentByTab` tail, which names it (`autoTabNames`). A tab on
 * a remote host is left out: its read copies the host's store over. */
async function adoptChatPrompts(ptyId: string): Promise<void> {
  if (isDetachedWindow()) return;
  const parts = splitPtyId(ptyId);
  const tab = parts && useTabsStore.getState().tabsByScope[parts.scope]?.find((entry) => entry.key === parts.key);
  if (!tab || parts.scope === ASSISTANT_SCOPE || !readsChatPrompts(tab)) return;
  const projectId = projectIdOfScope(parts.scope);
  const project = projectId ? useProjectsStore.getState().projects.find((entry) => entry.id === projectId) : undefined;
  if (tab.kind === "agent" && (tab.hostModel || hostTabId(tab, project))) return;
  const request = readerRequest(parts.scope, tab, resolveProjectDirectory(project) || undefined, undefined, READER_STEP);
  if (!request) return;
  const read = await invoke<SessionTranscript | null>("agent_tab_transcript", request).catch(() => null);
  if (!read?.available || !Array.isArray(read.entries)) return;
  const prompts = [...(read.cutPrompt ? [read.cutPrompt] : []), ...read.entries].flatMap((entry) =>
    entry.kind === "prompt" && entry.at ? [{ text: entry.cut ? `${entry.text}…` : entry.text, at: entry.at }] : []);
  if (!prompts.length) return;
  const tail = prompts.slice(-MAX_RECENT_PROMPTS);
  useAgentModelsStore.setState((state) => {
    const recentByTab = withEntry(state.recentByTab, ptyId, tail, sameRecent);
    return recentByTab === state.recentByTab ? state : { recentByTab };
  });
  await adoptTranscriptPrompts(parts.scope, tab, prompts);
}

/** One more read of an Antigravity tab that has no generated title yet, a few
 *  seconds after its turn ended (once per turn end, not a loop). */
function recheckTitle(ptyId: string): void {
  const parts = splitPtyId(ptyId);
  const tab = parts && useTabsStore.getState().tabsByScope[parts.scope]?.find((entry) => entry.key === parts.key);
  if (!tab || !hasGeneratedTitle(tab) || useAgentModelsStore.getState().titleByTab[ptyId]) return;
  setTimeout(() => refreshTab(ptyId), TITLE_RECHECK_MS);
}

/** A prompt was submitted to an agent tab — typed, or sent by the composer.
 *  One going into a tab that is already working starts no turn of its own:
 *  the CLI queues it, or runs a `/goal` inside the running turn, so no busy
 *  edge comes to re-read the record, and the GOAL mark (and the prompt chart's
 *  row) would wait for the turn's end — which a goal puts off for as long as it
 *  runs. Re-read once the agent has had time to write it. A quiet tab is left
 *  to its busy edge. */
export function noteAgentSubmit(ptyId: string): void {
  if (!useActivityStore.getState().busyByTab[ptyId]) return;
  setTimeout(() => refreshTab(ptyId), TURN_START_RECHECK_MS);
}

// A finished turn is the one moment the tag can have changed (a `/model` mid-
// session shows up in the next answer), and a turn *starting* is the moment
// a prompt was submitted — by whichever route — so both edges re-read for
// the Agents view and the phone at once, without either polling for them.
useActivityStore.subscribe((state, prev) => {
  if (state.lastDoneByTab !== prev.lastDoneByTab) {
    for (const [ptyId, at] of Object.entries(state.lastDoneByTab)) {
      if (prev.lastDoneByTab[ptyId] === at) continue;
      refreshTab(ptyId);
      recheckTitle(ptyId);
      void adoptChatPrompts(ptyId);
    }
  }
  if (state.busyByTab !== prev.busyByTab) {
    for (const [ptyId, busy] of Object.entries(state.busyByTab)) {
      if (busy && !prev.busyByTab[ptyId]) {
        refreshTab(ptyId, true);
        setTimeout(() => {
          refreshTab(ptyId, true);
          // Only now: a phone's send is on the history by then, under its name.
          void adoptChatPrompts(ptyId);
        }, TURN_START_RECHECK_MS);
      }
    }
  }
});
