/**
 * The first-forward confirmation of a runtime on a connected machine
 * (`docs/remote_runtime_chat_plan_part1.md` decision 7): before the first
 * tunnel of a runtime is opened from the UI in this app session — Add, Find,
 * Connect tunnel, a + menu pick, "Open with" — the user is asked once, with
 * both ends named ("<machine>, port N" and "this computer, private socket"),
 * the way `lib/remote/portForward` confirms a port forward.
 *
 * The yes is remembered per runtime id for the session, here, in the window:
 * never persisted, and not in the backend (the plan put it there; the backend
 * keeps no such memory, so a restart asks again and a spawn's own open, which
 * the backend does on `user_started`, never asks).
 *
 * The question itself is asked by the one host the main window mounts
 * (`components/models/RuntimeDialogsHost`), so a surface that closes on a click
 * (the + menu) can still ask. With no host (a popout, a test without one) the
 * answer is no.
 */

/** What the question names. */
export interface TunnelEnds {
  /** The machine's display label. */
  host: string;
  /** The server's port on the machine's loopback. */
  port: number;
}

type Asker = (ends: TunnelEnds) => Promise<boolean>;
type Teller = (text: string) => void;

const confirmed = new Set<string>();
let asker: Asker | null = null;
let teller: Teller | null = null;

/** Mount the asker (and the one-line message a closed surface reports
 *  through); returns the unmount. The newest registration wins. */
export function registerTunnelAsker(next: Asker, tell?: Teller): () => void {
  asker = next;
  teller = tell ?? null;
  return () => {
    if (asker === next) {
      asker = null;
      teller = null;
    }
  };
}

/** Report a refusal for a surface that has closed (a + menu pick on a runtime
 *  on a connected machine). Nothing when no host is mounted. */
export function tellRuntimeRefusal(text: string): void {
  teller?.(text);
}

/** Whether runtime `id`'s first forward was confirmed in this session. */
export function tunnelConfirmed(id: string): boolean {
  return confirmed.has(id);
}

/** Remember a yes for runtime `id` (Add and Find learn the id after asking). */
export function rememberTunnelConfirmed(id: string): void {
  confirmed.add(id);
}

/**
 * Ask once per runtime per session. `id` null: a runtime not saved yet (Add,
 * Find) — always asks; the caller remembers the new id afterwards.
 */
export async function confirmRuntimeTunnel(id: string | null, ends: TunnelEnds): Promise<boolean> {
  if (id && confirmed.has(id)) return true;
  const ask = asker;
  if (!ask) return false;
  const yes = await ask(ends);
  if (yes && id) confirmed.add(id);
  return yes;
}

/** Test seam: forget every yes and the asker. */
export function resetTunnelConfirmations(): void {
  confirmed.clear();
  asker = null;
  teller = null;
}
