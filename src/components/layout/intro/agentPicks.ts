/**
 * What the Your agents answer does: the owned CLIs become the + menu's quick
 * picks (`compact_tab_agents`) and, while no default agent is chosen, the
 * first of them becomes it (`default_agent_cmd`). A default that is not
 * installed yet is safe: every reader either picks among the installed CLIs or
 * launches it as it would launch the unset fallback, Claude.
 *
 * Only a value this page wrote is ever replaced or cleared; the marks remember
 * which those are. Anything the user set elsewhere gets the tick's own id
 * added or removed (quick picks) or stays as it is (default).
 */
import { storageKey } from "../../../lib/brand";
import { agentBinForId } from "../../../lib/agents/agentClis";
import { useSettingsStore } from "../../../stores/settings";
import type { Settings } from "../../../types";

/** What this page did before, per viewer (localStorage, like the picks). */
export interface AgentPickMarks {
  /** The question has an answer: detected CLIs are no longer pre-ticked. */
  asked?: boolean;
  /** The quick-pick list as this page last wrote it. */
  quickPicks?: string[];
  /** The default agent as this page last wrote it. */
  defaultAgent?: string;
}

type PickSettings = Pick<Settings, "compact_tab_agents" | "default_agent_cmd">;

/** A settings value names a CLI by its registry id or its binary. */
const names = (value: string, id: string) => value === id || value === agentBinForId(id);

const sameList = (a: readonly string[], b: readonly string[] | undefined) =>
  !!b && a.length === b.length && a.every((id, i) => id === b[i]);

/** The settings patch (only what changes; `undefined` = back to the default)
 *  and the new marks for an answer that went from `before` to `owned`. */
export function planAgentPicks(
  settings: PickSettings,
  marks: AgentPickMarks,
  before: readonly string[],
  owned: readonly string[],
): { patch: Partial<PickSettings>; marks: AgentPickMarks } {
  const patch: Partial<PickSettings> = {};
  const next: AgentPickMarks = { asked: true };

  const list = settings.compact_tab_agents ?? undefined;
  if (!list || sameList(list, marks.quickPicks)) {
    const picks = owned.length > 0 ? [...owned] : undefined;
    if (picks ? !sameList(picks, list) : list) patch.compact_tab_agents = picks;
    if (picks) next.quickPicks = picks;
  } else {
    const removed = before.filter((id) => !owned.includes(id));
    const added = owned.filter((id) => !before.includes(id) && !list.some((value) => names(value, id)));
    const kept = list.filter((value) => !removed.some((id) => names(value, id)));
    if (added.length > 0 || kept.length < list.length) patch.compact_tab_agents = [...kept, ...added];
  }

  const current = settings.default_agent_cmd?.trim() || undefined;
  const ours = !!current && current === marks.defaultAgent;
  if (!current || (ours && !owned.some((id) => names(current, id)))) {
    if (owned[0] !== current) patch.default_agent_cmd = owned[0];
    if (owned[0]) next.defaultAgent = owned[0];
  } else if (ours) {
    next.defaultAgent = current;
  }
  return { patch, marks: next };
}

const MARKS_KEY = storageKey("intro.agentPicks");

export function readAgentPickMarks(): AgentPickMarks {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(MARKS_KEY) ?? "{}");
    if (!raw || typeof raw !== "object") return {};
    const { asked, quickPicks, defaultAgent } = raw as Record<string, unknown>;
    return {
      ...(asked === true ? { asked } : {}),
      ...(Array.isArray(quickPicks) ? { quickPicks: quickPicks.filter((id): id is string => typeof id === "string") } : {}),
      ...(typeof defaultAgent === "string" ? { defaultAgent } : {}),
    };
  } catch {
    return {};
  }
}

export function writeAgentPickMarks(marks: AgentPickMarks): void {
  try {
    localStorage.setItem(MARKS_KEY, JSON.stringify(marks));
  } catch {
    // Private window / blocked storage: the settings then count as the user's own.
  }
}

// One write at a time, in click order: each reads the settings the one before
// left behind, so quick clicks cannot drop each other's id.
let queue: Promise<void> = Promise.resolve();

/** Saves what an answer changes; rejects when the settings could not be read
 *  or written (the marks then stay as they were). */
export function applyAgentPicks(before: readonly string[], owned: readonly string[]): Promise<void> {
  const run = queue.then(async () => {
    const store = useSettingsStore.getState();
    if (!store.settings) await store.load();
    const settings = useSettingsStore.getState().settings ?? ({} as PickSettings);
    const { patch, marks } = planAgentPicks(settings, readAgentPickMarks(), before, owned);
    if (Object.keys(patch).length > 0) await store.updateSettings(patch);
    writeAgentPickMarks(marks);
  });
  queue = run.catch(() => {});
  return run;
}
