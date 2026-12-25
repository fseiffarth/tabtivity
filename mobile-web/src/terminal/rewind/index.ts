/**
 * Editing an earlier message of a chat: the CLI's own way back to a prompt
 * (Claude's `/rewind`, Codex's backtrack, …), walked on its screen so the
 * edited prompt is answered from there. One file a CLI; each says what was
 * probed on which version. Shared by the desktop Chat and the phone's.
 */

import { antigravityRewind } from "./antigravity";
import { claudeRewind } from "./claude";
import { codexRewind } from "./codex";
import { copilotRewind } from "./copilot";
import { cursorRewind } from "./cursor";
import { museRewind } from "./muse";
import { openCodeRewind } from "./opencode";
import type { RewindWalk } from "./types";

export type { RewindResult, RewindTarget, RewindWalk } from "./types";

const WALKS = new Map<string, RewindWalk | null>([
  ["claude", claudeRewind],
  ["codex", codexRewind],
  ["opencode", openCodeRewind],
  ["copilot", copilotRewind],
  ["antigravity", antigravityRewind],
  ["cursor", cursorRewind],
  ["muse", museRewind],
]);

/** `family`'s walk (`agentFamily`), or null when its CLI has no way back. */
export function rewindWalk(family: string): RewindWalk | null {
  return WALKS.get(family) ?? null;
}
