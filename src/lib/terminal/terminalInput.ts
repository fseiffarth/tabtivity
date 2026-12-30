import { invoke } from "@tauri-apps/api/core";
import { ENTER_KEY_CODE } from "../../../shared/agentComposer";
import { forgetDraft } from "../agents/promptCount";

const MAX_CHUNK_BYTES = 64 * 1024;
const MAX_BACKLOG_BYTES = 8 * 1024 * 1024;

interface Request {
  remaining: number;
  resolve: () => void;
  reject: (error: unknown) => void;
}

interface Segment {
  data: Uint8Array;
  request: Request;
}

class PtyInputPump {
  private queue: Segment[] = [];
  private backlogBytes = 0;
  private running = false;
  private closed = false;

  constructor(private readonly id: string) {}

  enqueue(data: Uint8Array): Promise<void> {
    if (this.closed) return Promise.reject(new Error(`terminal '${this.id}' input is closed`));
    if (data.byteLength === 0) return Promise.resolve();
    if (this.backlogBytes + data.byteLength > MAX_BACKLOG_BYTES) {
      return Promise.reject(
        new Error(`terminal input backlog exceeded ${MAX_BACKLOG_BYTES / 1024 / 1024} MiB`),
      );
    }

    return new Promise<void>((resolve, reject) => {
      const count = Math.ceil(data.byteLength / MAX_CHUNK_BYTES);
      const request: Request = { remaining: count, resolve, reject };
      for (let offset = 0; offset < data.byteLength; offset += MAX_CHUNK_BYTES) {
        this.queue.push({
          data: data.slice(offset, Math.min(offset + MAX_CHUNK_BYTES, data.byteLength)),
          request,
        });
      }
      this.backlogBytes += data.byteLength;
      if (!this.running) void this.drain();
    });
  }

  close(): void {
    this.closed = true;
    const error = new Error(`terminal '${this.id}' input was closed`);
    const requests = new Set(this.queue.map((segment) => segment.request));
    this.queue = [];
    this.backlogBytes = 0;
    requests.forEach((request) => request.reject(error));
  }

  private async drain(): Promise<void> {
    this.running = true;
    while (!this.closed && this.queue.length > 0) {
      const batch: Segment[] = [];
      let bytes = 0;
      while (this.queue.length > 0) {
        const next = this.queue[0];
        if (bytes > 0 && bytes + next.data.byteLength > MAX_CHUNK_BYTES) break;
        batch.push(this.queue.shift()!);
        bytes += next.data.byteLength;
      }
      const data = new Uint8Array(bytes);
      let offset = 0;
      for (const segment of batch) {
        data.set(segment.data, offset);
        offset += segment.data.byteLength;
      }

      try {
        await invoke("pty_write", { id: this.id, data });
        this.backlogBytes -= bytes;
        for (const segment of batch) {
          segment.request.remaining -= 1;
          if (segment.request.remaining === 0) segment.request.resolve();
        }
      } catch (error) {
        const requests = new Set([
          ...batch.map((segment) => segment.request),
          ...this.queue.map((segment) => segment.request),
        ]);
        this.queue = [];
        this.backlogBytes = 0;
        requests.forEach((request) => request.reject(error));
        break;
      }
    }
    this.running = false;
  }
}

const pumps = new Map<string, PtyInputPump>();

/** FIFO, bounded input path shared by typing, paste, and synthesized input. */
/** The chunk holds a bracketed paste's opening marker, `ESC [ 2 0 0 ~`. */
function hasPasteStart(data: Uint8Array): boolean {
  for (let index = data.indexOf(0x1b); index >= 0 && index + 5 < data.length; index = data.indexOf(0x1b, index + 1)) {
    if (data[index + 1] === 0x5b && data[index + 2] === 0x32 && data[index + 3] === 0x30 && data[index + 4] === 0x30 && data[index + 5] === 0x7e) return true;
  }
  return false;
}

/** {@link ENTER_KEY_CODE}, a write of its own. */
function isEnterKeyCode(data: Uint8Array): boolean {
  return data.length === ENTER_KEY_CODE.length && data.every((byte, index) => byte === ENTER_KEY_CODE.charCodeAt(index));
}

export function writePtyInput(id: string, data: Uint8Array): Promise<void> {
  // An Enter, or the line reset a send from the app starts with, empties the
  // input box whoever typed it: no draft of the user's is left there to keep.
  // Not a paste's line breaks (xterm sends them as CR): those stay in the box.
  if ((data.includes(0x0d) && !hasPasteStart(data)) || isEnterKeyCode(data) || (data[0] === 0x01 && data[1] === 0x0b)) forgetDraft(id);
  let pump = pumps.get(id);
  if (!pump) {
    pump = new PtyInputPump(id);
    pumps.set(id, pump);
  }
  return pump.enqueue(data);
}

/**
 * Take the pane out of tmux's copy mode, if it is in it, before the app types
 * into it on the user's behalf (a chat's send, an answer button, Stop): a
 * mouse wheel over a local terminal leaves the pane there, frozen, and keys
 * would then drive copy mode instead of reaching the agent. A pane in no mode,
 * or one no local tmux holds, is left alone. Never rejects: a pane it cannot
 * reach fails the write that follows instead. Keys the user types into the
 * terminal do not come through here, so copy mode stays usable by hand.
 */
export function leavePtyCopyMode(id: string): Promise<void> {
  return invoke("pty_leave_copy_mode", { id }).then(() => undefined, () => undefined);
}

/** {@link writePtyInput} for keys the app types on the user's behalf: the
 *  pane leaves copy mode first ({@link leavePtyCopyMode}). */
export async function writeAppInput(id: string, data: Uint8Array): Promise<void> {
  await leavePtyCopyMode(id);
  return writePtyInput(id, data);
}

/** Forget queued input for a PTY generation during unmount/respawn. */
export function clearPtyInput(id: string): void {
  const pump = pumps.get(id);
  if (!pump) return;
  pumps.delete(id);
  pump.close();
}

/** Test-only reset for the module-level per-PTY pumps. */
export function _clearAllPtyInputsForTest(): void {
  for (const pump of pumps.values()) pump.close();
  pumps.clear();
}
