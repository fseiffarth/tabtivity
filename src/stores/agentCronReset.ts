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
  /** Agents whose last warm-up ended at once on "not signed in" (`signed_out`,
   *  F6 of `docs/cli_new_features_plan.md`). Kept apart from `agents`: both
   *  schedule modes set it, and leaving reset mode does not make the CLI
   *  signed in. Cleared by a later successful start or a stored login. */
  signedOut: Record<string, true>;
  patch: (cmd: string, info: AgentCronResetInfo) => void;
  setSignedOut: (cmd: string, signedOut: boolean) => void;
  clear: () => void;
}

export const useAgentCronResetStore = create<AgentCronResetState>((set) => ({
  agents: {},
  signedOut: {},
  patch: (cmd, info) => set((s) => ({ agents: { ...s.agents, [cmd]: { ...s.agents[cmd], ...info } } })),
  setSignedOut: (cmd, signedOut) =>
    set((s) => {
      if ((s.signedOut[cmd] === true) === signedOut) return s;
      const next = { ...s.signedOut };
      if (signedOut) next[cmd] = true;
      else delete next[cmd];
      return { signedOut: next };
    }),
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
