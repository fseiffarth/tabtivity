import type { SessionTranscript } from "../agents/agentReader";

/**
 * What the Inbox's context column says beside a selected agent, read off what
 * the Chat already reads (`agent_tab_transcript`, `agent_tab_changes`). Only
 * what the CLI recorded: nothing is guessed, and a part with no record is left
 * out.
 */

/** The tool call the agent waits on: a shell command line, or a tool with the
 *  file or address it acts on. */
export type WaitingCall =
  | { kind: "command"; command: string; description?: string; cut?: boolean }
  | { kind: "tool"; name: string; subject: string };

export interface LastCommand {
  command: string;
  /** Its exit code, where the CLI records one. */
  exit?: number;
}

export interface ChangedFile {
  path: string;
  added: number;
  removed: number;
}

/**
 * The call with no result yet, for an agent that waits on a decision (ask only
 * then: while it works the same call is merely running). A foreground shell
 * first, then a tool that names what it acts on, then a CLI's unfinished shell
 * step.
 */
export function waitingCall(read: SessionTranscript | null): WaitingCall | null {
  if (!read?.available) return null;
  const shell = [...(read.shells ?? [])].reverse().find((s) => !s.background);
  if (shell) return { kind: "command", command: shell.command, description: shell.description, cut: shell.cut };
  const tool = [...(read.waitingTools ?? [])].reverse().find((t) => !!t.subject);
  if (tool?.subject) return { kind: "tool", name: tool.name, subject: tool.subject };
  const step = [...read.entries].reverse().find((e) => e.kind === "step" && e.running && !!e.step?.command);
  return step?.step?.command ? { kind: "command", command: step.step.command } : null;
}

/** The newest shell command that is not the one being waited on. */
export function lastCommand(read: SessionTranscript | null, waiting: WaitingCall | null): LastCommand | null {
  if (!read?.available) return null;
  const step = [...read.entries].reverse().find((e) => e.kind === "step" && !e.running && !!e.step?.command);
  if (step?.step?.command) return { command: step.step.command, exit: step.step.exit };
  // The entries asked for may hold no shell call; the read's own list of them
  // goes further back. It says nothing about how a command ended.
  const asked = waiting?.kind === "command" ? waiting.command : null;
  const shell = [...(read.shellsRun ?? [])].reverse().find((s) => s.command !== asked);
  return shell ? { command: shell.command } : null;
}

/** The files the conversation changed, one row each with its totals, in the
 *  order the changes list them (newest first). */
export function changedFiles(changes: readonly { path: string; added: number; removed: number }[]): ChangedFile[] {
  const byPath = new Map<string, ChangedFile>();
  for (const change of changes) {
    const file = byPath.get(change.path) ?? { path: change.path, added: 0, removed: 0 };
    file.added += change.added;
    file.removed += change.removed;
    byPath.set(change.path, file);
  }
  return [...byPath.values()];
}
