import type { Terminal } from "@xterm/xterm";

/** One run of `TerminalView`'s spawn effect, as the parts of it that live in
 *  their own files read it: at call time, never captured. */
export interface TerminalLife {
  /** The pane's xterm: null before its first show and after teardown. */
  term(): Terminal | null;
  /** The effect's cleanup has run. */
  cancelled(): boolean;
}

/** What a part registers on the terminal, disposed before the terminal itself. */
export type TerminalDisposables = Array<{ dispose(): void }>;
