import type { QueuePullDriver, QueuePullTiming } from "../queuePull";

/** The earlier prompt a chat edits, as its transcript records it. */
export interface RewindTarget {
  /** Its words, as recorded; `cut` when the transcript read shortened them. */
  text: string;
  cut?: boolean;
  /** The prompts recorded after it, oldest first. A walk counts back over
   * them and checks the row it lands on against `text`: two prompts may say
   * the same, so neither is enough alone. */
  later: readonly string[];
}

export type RewindResult =
  /** The CLI's conversation now ends before the prompt, its input box is
   * empty and the edited prompt can be sent the ordinary way. */
  | { ok: true }
  /** Nothing was dropped and the CLI is back at its input box:
   * `busy` a turn runs or a question is open; `not_found` its picker does not
   * list the prompt; `not_offered` this version or screen has no way back.
   * `stuck`: the walk lost its place, so nothing may be sent after it. */
  | { ok: false; reason: "busy" | "not_found" | "not_offered" | "stuck" };

/** Takes one CLI's conversation back to before `target`, leaving the files as
 * they are. Every step is read back off the screen before the next key. */
export type RewindWalk = (driver: QueuePullDriver, target: RewindTarget, timing?: QueuePullTiming) => Promise<RewindResult>;
