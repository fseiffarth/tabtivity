import { useEffect, useRef, useState, type MutableRefObject } from "react";
import type { Terminal } from "@xterm/xterm";
import { invoke } from "@tauri-apps/api/core";
import { buildScaffoldFillPrompt } from "../../lib/projects/scaffold";
import { agentsEmptyDismissed, dismissAgentsEmpty } from "./TerminalAgentsEmptyCard";

/** The one-time card of a project whose AGENTS.md is still empty
 *  (`TerminalAgentsEmptyCard`): whether to show it, and its Fill. */
export function useTerminalAgentsEmpty({ agentPane, projectId, visible, termRef }: {
  agentPane: boolean;
  projectId: string | null;
  visible: boolean;
  termRef: MutableRefObject<Terminal | null>;
}) {
  // The project's AGENTS.md still holds no guidance: offer the one-time fill card.
  const [agentsEmpty, setAgentsEmpty] = useState(false);
  // Per project: its probe is out, or was answered and acted on. A project not
  // in here may be asked (an answer nobody took, a failed probe).
  const probes = useRef(new Map<string, "asking" | "answered">());
  // The project an answer is taken for now: null while the pane is hidden.
  const wanted = useRef<string | null>(null);
  // One-time empty-AGENTS.md card: only agent panes of a real project probe,
  // only while visible (hidden panes catch up on show), at most once per
  // project, and never after the user dismissed it.
  useEffect(() => {
    if (!agentPane || !projectId || !visible) return;
    if (agentsEmptyDismissed(projectId)) return;
    wanted.current = projectId;
    if (!probes.current.has(projectId)) {
      probes.current.set(projectId, "asking");
      invoke<boolean>("project_agents_empty", { projectId })
        .then((empty) => {
          if (wanted.current !== projectId) {
            probes.current.delete(projectId);
            return;
          }
          probes.current.set(projectId, "answered");
          // Dismissed in another pane of the project meanwhile: not again here.
          if (empty && !agentsEmptyDismissed(projectId)) setAgentsEmpty(true);
        })
        .catch(() => probes.current.delete(projectId));
    }
    return () => {
      wanted.current = null;
    };
  }, [agentPane, projectId, visible]);

  // Paste the AGENTS.md fill instruction for the user to extend with their
  // own project description and submit themselves — never submitted for
  // them, so it cannot answer a trust dialog or a half-booted TUI.
  const fillAgentsEmpty = () => {
    termRef.current?.paste(`${buildScaffoldFillPrompt(["AGENTS.md"])}\n`);
    termRef.current?.focus();
    if (projectId) dismissAgentsEmpty(projectId);
    setAgentsEmpty(false);
  };
  return { agentsEmpty, setAgentsEmpty, fillAgentsEmpty };
}
