import { create } from "zustand";

/**
 * What the warm-up's reset mode has learned per agent (`AgentCronHost` writes
 * it), for the readers that show the schedule: the Manage CLIs row and the
 * cockpit's Tonight. In memory only — the host reads every agent again on
 * load, and nothing here decides a send.
 */
export interface AgentCronResetInfo {
  /** The CLI's usage readout can name a reset. False sends the agent back to
   *  the fixed times; absent means not read yet. */
  capable?: boolean;
  /** When the host reads this agent next, ms. */
  nextCheckAt?: number;
  /** The open window's reset, ms, when one was read. */
  resetAt?: number | null;
}

interface AgentCronResetState {
  agents: Record<string, AgentCronResetInfo>;
  patch: (cmd: string, info: AgentCronResetInfo) => void;
  clear: () => void;
}

export const useAgentCronResetStore = create<AgentCronResetState>((set) => ({
  agents: {},
  patch: (cmd, info) => set((s) => ({ agents: { ...s.agents, [cmd]: { ...s.agents[cmd], ...info } } })),
  clear: () => set({ agents: {} }),
}));

/** The agents chained on their own window: every one not known to be unable
 *  to say (an agent not read yet counts as chained, since the host reads it at
 *  its first tick). */
export function resetChainedCmds(
  cmds: readonly string[],
  agents: Record<string, AgentCronResetInfo>,
): Set<string> {
  return new Set(cmds.filter((cmd) => agents[cmd]?.capable !== false));
}
