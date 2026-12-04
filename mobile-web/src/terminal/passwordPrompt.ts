/**
 * Whether the pane is asking for a password: sudo's `[sudo] password for …:`,
 * a bare "Password" line, OpenSSH's `…'s password` and `Enter passphrase for
 * …`, OpenVPN's `Enter Auth Password`. While it is, the composer is a secret
 * field (`Terminal.tsx`): no draft, no "Sent", no history, no suggestions.
 *
 * Read from screen text, which the program on the other end controls, so it
 * may only ever make the composer MORE careful: a false positive hides the
 * typing and nothing else. Nothing here may send, open or decide anything.
 */

/** The prompt's last words: a password word, a few more (`for user`,
 * `for key '/home/u/.ssh/id_ed25519'`), then the colon the cursor sits after.
 * sudo and OpenSSH translate their prompts, so the phone's languages are in. */
const PROMPT = /(?:password|passphrase|pass phrase|passwort|kennwort|mot de passe|contraseña|senha)[^:]{0,100}:$/iu;

/** Longer than any prompt: a line of output that merely ends in one. */
const MAX_PROMPT = 160;

/** `rows`: the bottom of the screen, as drawn. Its last non-empty row is the
 * one the cursor waits on. */
export function showsPasswordPrompt(rows: readonly string[]): boolean {
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index].trim();
    if (!row) continue;
    return row.length <= MAX_PROMPT && PROMPT.test(row);
  }
  return false;
}
