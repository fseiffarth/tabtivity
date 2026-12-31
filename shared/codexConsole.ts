/** End, then Enter. */
export const CODEX_CONSOLE_SUBMIT = "\u001b[F\r";
/** Alt+Enter: a line break in Codex's box, never a submit. One write, or its
 * Esc is the key that stops a turn. */
const LINE_BREAK = "\u001b\r";

/**
 * `agentInputWrites` / `agentQueueWrites` for a Codex straight on this Windows
 * machine's console; the phone bridge's twin is `session_mux::codex_console`,
 * which has the why: a pseudoconsole can hand Codex a paste a key at a time, and
 * an Enter or Tab close behind is taken as more of it, `\n` dropped. End in
 * front of the submit key ends that however late Codex reads it.
 */
export function codexConsoleWrites(writes: readonly string[]): string[] {
  // The keys that submit: the Enter, and the Tab before it that queues.
  const submit = writes.length - (writes[writes.length - 2] === "\t" ? 2 : 1);
  return writes.map((write, index) => {
    if (index === submit) return `\u001b[F${write}`;
    if (index > submit) return write;
    return write.replace(/\r\n?|\n/gu, LINE_BREAK);
  });
}
