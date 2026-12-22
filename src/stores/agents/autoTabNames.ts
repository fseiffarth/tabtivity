import { firstPromptTabName, holdsAutoLabel, isResumeLaunch, promptTabName } from "../../lib/agents/autoTabName";
import { splitPtyId } from "../../lib/terminal/ptyId";
import { useSettingsStore } from "../settings";
import { useTabsStore } from "../tabs";
import { useAgentModelsStore } from "./agentModels";

/**
 * The naming half of "agent tabs named by their task"
 * (`lib/agents/autoTabName`). It reads no transcript of its own: it follows
 * the prompts `agentModels` already reads at every turn's start and end —
 * whatever route a prompt took (typed, the Reader's composer, the phone, a
 * schedule) — and gives a tab that still holds the label Tabtivity gave it
 * the name of its first prompt, once.
 *
 * A `/clear` starts a new conversation in the same tab (`noteAutoNameRoll`):
 * a tab still carrying its automatic name is named again by the first prompt
 * of the new one — a resumed or restored tab too, which opened unarmed, while
 * its label is its CLI's own. The prompts read before the clear are its baseline — a read
 * still pointed at the cleared conversation brings nothing new. In memory
 * only: a relaunch before the next prompt simply keeps the old name.
 *
 * A CLI that names its conversations itself (Antigravity, whose status line
 * hands over `conversation_title`: `titleByTab`) names the tab by that title
 * instead of the first prompt, as soon as it exists and for as long as the tab
 * holds its automatic label; the title follows the name rules of a prompt
 * (`promptTabName`: one line, cut at a word). A user's rename ends it, as it
 * ends the prompt's.
 *
 * Main window only (`AppShell`): the one heap that owns every tab, popouts'
 * included, so a name is written once.
 */

/** Prompts of the conversation a `/clear` ended, per composed PTY id. */
const clearedPrompts = new Map<string, Set<string>>();

/** Tabs whose name so far came off the screen echo (`promptByTab` without a
 *  timed tail). A turn's start reads the screen before the CLI has written
 *  the prompt to its transcript, and the echo read can take a CLI's own notice
 *  for a prompt (a Codex "Watch now / Don't ask again" box once named a
 *  tab). The transcript's first prompt, once read, replaces such a name. In
 *  memory only, like `clearedPrompts`. */
const screenNamed = new Set<string>();

const promptKey = (text: string, at = "") => `${at}\u0000${text}`;

/** The prompts this store knows for `ptyId`, as baseline keys. */
function knownPromptKeys(ptyId: string): Set<string> {
  const state = useAgentModelsStore.getState();
  const keys = new Set<string>();
  for (const prompt of state.recentByTab[ptyId] ?? []) keys.add(promptKey(prompt.text, prompt.at));
  const last = state.promptByTab[ptyId];
  if (last) keys.add(promptKey(last));
  return keys;
}

/** Whether the user left task names on (Settings → Agents; on by default). */
function autoNamesOn(): boolean {
  return useSettingsStore.getState().settings?.agent_tab_auto_name !== false;
}

/** The prompts that may name `ptyId`, oldest first: the timed tail where the
 *  transcript has one, else the one line the screen echo found (`screen`). */
function namingPrompts(ptyId: string, baseline: Set<string> | undefined): { prompts: string[]; screen: boolean } {
  const state = useAgentModelsStore.getState();
  const recent = state.recentByTab[ptyId];
  if (recent?.length) {
    const prompts = recent.filter((prompt) => !baseline?.has(promptKey(prompt.text, prompt.at))).map((prompt) => prompt.text);
    return { prompts, screen: false };
  }
  const last = state.promptByTab[ptyId];
  return { prompts: last && !baseline?.has(promptKey(last)) ? [last] : [], screen: true };
}

/** Name `ptyId`'s tab from its prompts, when it is waiting for a name. */
export function autoNameTab(ptyId: string): void {
  if (!autoNamesOn()) return;
  const parts = splitPtyId(ptyId);
  if (!parts) return;
  let tab = useTabsStore.getState().tabsByScope[parts.scope]?.find((entry) => entry.key === parts.key);
  // Phone-created and older/restored tabs may predate autoLabel. A default
  // CLI label is eligible; a custom label or a broken existing match is not.
  if (tab && tab.autoLabel === undefined && !isResumeLaunch(tab.args) && namingPrompts(ptyId, undefined).prompts.length
      && useTabsStore.getState().armAutoLabelInScope(parts.scope, parts.key)) {
    tab = useTabsStore.getState().tabsByScope[parts.scope]?.find((entry) => entry.key === parts.key);
  }
  if (!tab || !holdsAutoLabel(tab)) {
    clearedPrompts.delete(ptyId);
    screenNamed.delete(ptyId);
    return;
  }
  // The CLI's own title, once it has one, outranks the first prompt. Not while
  // a `/clear` waits for the new conversation's first prompt: the title still
  // there is the cleared conversation's, and the baseline must stay.
  const generated = useAgentModelsStore.getState().titleByTab[ptyId];
  const titled = generated && !clearedPrompts.has(ptyId) ? promptTabName(generated) : null;
  if (titled) {
    screenNamed.delete(ptyId);
    if (tab.taskName !== titled || !tab.autoNamed) useTabsStore.getState().autoNameTabInScope(parts.scope, parts.key, titled);
    return;
  }
  const baseline = clearedPrompts.get(ptyId);
  const reading = namingPrompts(ptyId, baseline);
  // Named once — unless that name came off the screen and the transcript has
  // since given the first prompt itself.
  if (tab.autoNamed && !baseline && !(screenNamed.has(ptyId) && !reading.screen)) return;
  const name = firstPromptTabName(reading.prompts);
  if (!name) return;
  clearedPrompts.delete(ptyId);
  if (reading.screen) screenNamed.add(ptyId);
  else screenNamed.delete(ptyId);
  if (tab.taskName !== name || !tab.autoNamed) useTabsStore.getState().autoNameTabInScope(parts.scope, parts.key, name);
}

/** A tab's session (re)started (`agent-session-roll`): after a `/clear`, a
 *  tab still carrying its automatic name — or its CLI's own, when it opened
 *  unarmed — waits for the new conversation's first prompt. */
export function noteAutoNameRoll(ptyId: string, source: string): void {
  if (source !== "clear" || !autoNamesOn()) return;
  const parts = splitPtyId(ptyId);
  // A tab that opened unarmed (resumed, restored) is armed by the clear while
  // its label is still its CLI's name (`autoLabelOnClear`).
  if (!parts) return;
  // Install the baseline before arming: the tab subscription can catch up
  // synchronously as soon as the marker is written.
  clearedPrompts.set(ptyId, knownPromptKeys(ptyId));
  if (!useTabsStore.getState().armAutoLabelInScope(parts.scope, parts.key)) clearedPrompts.delete(ptyId);
}

/** Follow the prompt reads; returns the unsubscribe. */
export function startAutoTabNames(): () => void {
  const stopModels = useAgentModelsStore.subscribe((state, prev) => {
    if (state.recentByTab === prev.recentByTab && state.promptByTab === prev.promptByTab
      && state.titleByTab === prev.titleByTab) return;
    const changed = new Set<string>();
    for (const ptyId of Object.keys(state.titleByTab)) {
      if (state.titleByTab[ptyId] !== prev.titleByTab[ptyId]) changed.add(ptyId);
    }
    for (const ptyId of Object.keys(state.recentByTab)) {
      if (state.recentByTab[ptyId] !== prev.recentByTab[ptyId]) changed.add(ptyId);
    }
    for (const ptyId of Object.keys(state.promptByTab)) {
      if (state.promptByTab[ptyId] !== prev.promptByTab[ptyId]) changed.add(ptyId);
    }
    for (const ptyId of changed) autoNameTab(ptyId);
  });
  // A prompt can arrive before the saved tab is hydrated (or before this
  // subscriber mounts). Catch up when tabs appear, using the same guards.
  const catchUp = () => {
    for (const [scope, tabs] of Object.entries(useTabsStore.getState().tabsByScope)) {
      for (const tab of tabs) autoNameTab(`${scope}:${tab.key}`);
    }
  };
  const stopTabs = useTabsStore.subscribe((state, prev) => {
    if (state.tabsByScope !== prev.tabsByScope) catchUp();
  });
  catchUp();
  return () => { stopModels(); stopTabs(); };

}

/** Test seam. */
export function _resetAutoTabNamesForTest(): void {
  clearedPrompts.clear();
  screenNamed.clear();
}
