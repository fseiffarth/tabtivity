import { stripAnsi } from "../agents/prompt/prompt";

/// Braille pattern cells (U+2800–U+28FF), which an agent TUI paints as
/// decoration, never as content. Codex 0.154 fills the empty rows around its
/// composer with a drifting field of them — ~1.2 KB of visible cells every
/// 150ms, for as long as it sits idle, once the terminal answers its
/// background-colour query (xterm.js does). Counted as text, that animation
/// kept a commanded Codex tab "working" forever after its turn ended, and
/// pushed the prompt it was waiting on out of the tail. The cost is a TUI whose
/// ONLY sign of life is a lone braille spinner cell; every agent Tabtivity knows
/// repaints a status word or a timer beside its spinner.
export const BRAILLE_CELLS = /[\u2800-\u28ff]/g;

/// Claude Code's `/snow` (2.1.356, on by itself for some accounts): flakes drift
/// down the empty rows of a new session for as long as it idles, a repaint every
/// 160 ms. The small ones are single braille dots, the large ones `*` and `✻`.
/// Read as text they kept the tab from ever going quiet, so a new session never
/// counted as started and the Chat's prompts were held for good.
const SNOW_FLAKES = /[*✻]/g;

/** Whether `data` paints falling snow and nothing else. The braille dot is
 *  required: Claude's working spinner repaints a lone `✻` or `*` of its own. */
export function paintsOnlySnow(data: string): boolean {
  const cells = stripAnsi(data);
  const rest = cells.replace(BRAILLE_CELLS, "");
  return rest.length !== cells.length && !/\S/.test(rest.replace(SNOW_FLAKES, ""));
}
