// The Worker's message handler as a plain function, so tests (and the
// no-Worker fallback of `parse.ts`) call it directly. `parseWorker.ts` is only
// the `onmessage` glue around it.

import { ModelError } from "./errors";
import { parseObject } from "./loaders";
import { errorReply, type WireReply, type WireRequest } from "./wire";
import { serializeModel } from "./serialize";

export interface HandlerResult {
  reply: WireReply;
  /** Every buffer in `reply`, once each, for `postMessage`'s transfer list. */
  transfer: ArrayBuffer[];
}

const FORMATS = new Set(["stl", "obj", "ply", "glb", "3mf"]);

/** Parse one request. Never throws: a `ModelError` (or anything a loader threw)
 *  comes back as an error reply with its code, so the page decides what to
 *  show. The byte cap is checked again here, with the real bytes. */
export async function handleParse(request: WireRequest): Promise<HandlerResult> {
  try {
    if (
      !request ||
      request.kind !== "parse" ||
      !FORMATS.has(request.format) ||
      (request.host !== "desktop" && request.host !== "phone") ||
      typeof request.maxTriangles !== "number" ||
      !(request.maxTriangles >= 0)
    ) {
      throw new ModelError("parse_failed", { detail: "the parse request is malformed" });
    }
    const { model, images } = await parseObject(request.bytes, request.format, {
      host: request.host,
      maxTriangles: request.maxTriangles,
    });
    try {
      const out = serializeModel(request.format, model.object, images, request.bytes);
      return { reply: out.model, transfer: out.transfer };
    } finally {
      // The scene was only the route to the plain data; nothing here is shown.
      model.dispose();
    }
  } catch (e) {
    const error = e instanceof ModelError ? e : new ModelError("parse_failed", { detail: e instanceof Error ? e.message : String(e) });
    return { reply: errorReply(error), transfer: [] };
  }
}

export interface WorkerScope {
  onmessage: ((event: { data: unknown }) => void) | null;
  postMessage(message: unknown, transfer: ArrayBuffer[]): void;
}

/** The Worker's glue: answer a request with `handleParse`. A reply that cannot
 *  be posted (a DataCloneError) is answered with a `parse_failed` error reply
 *  instead of leaving the page to wait out its timeout. */
export function serve(scope: WorkerScope, handle: (request: WireRequest) => Promise<HandlerResult> = handleParse): void {
  scope.onmessage = (event) => {
    void handle(event.data as WireRequest)
      .then(({ reply, transfer }) => scope.postMessage(reply, transfer))
      .catch(() => {
        try {
          scope.postMessage(errorReply(new ModelError("parse_failed", { detail: "the reply could not be sent" })), []);
        } catch {
          /* nothing left to say: the page's timeout ends it */
        }
      });
  };
}
