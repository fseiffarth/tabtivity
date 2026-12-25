/**
 * What pdf.js's legacy build calls and does not polyfill itself, for older
 * WebKit (the system WebView of an older macOS or iOS). Import this for its
 * side effect before pdf.js, in every realm pdf.js runs in. Each piece is
 * installed only where it is missing.
 *
 * - `ReadableStream` async iteration (Safari 26.4): `getTextContent` is a
 *   `for await` over a stream, so without it selection, copy, find and outline
 *   matching all fail while the page still draws.
 * - `Promise.withResolvers`, `AbortSignal.any`,
 *   `ArrayBuffer.prototype.transferToFixedLength` (Safari 17.4).
 */

/** Whether this engine's Worker, too, needs this module (`pdfWorkerEntry.ts`).
 *  Read before anything is installed. Stream iteration does not count: the one
 *  place the worker uses it falls back to pdf.js's own inflate. */
export const workerNeedsPolyfills =
  typeof (Promise as { withResolvers?: unknown }).withResolvers !== "function" ||
  typeof (ArrayBuffer.prototype as { transferToFixedLength?: unknown }).transferToFixedLength !== "function";

function define(target: object, key: PropertyKey, value: unknown): void {
  Object.defineProperty(target, key, { value, writable: true, configurable: true, enumerable: false });
}

/** `ReadableStream.prototype.values`, per the Streams standard. */
function values<T>(this: ReadableStream<T>, options?: { preventCancel?: boolean }) {
  const preventCancel = !!options?.preventCancel;
  const reader = this.getReader();
  let finished = false;
  let ongoing: Promise<unknown> | null = null;

  const release = () => {
    finished = true;
    reader.releaseLock();
  };
  /** `next` and `return` run one after another, whatever the caller overlaps. */
  const inTurn = <R>(step: () => Promise<R>): Promise<R> => {
    const done = ongoing ? ongoing.then(step, step) : step();
    ongoing = done;
    return done;
  };
  const read = async (): Promise<IteratorResult<T, undefined>> => {
    if (finished) return { done: true, value: undefined };
    let result;
    try {
      result = await reader.read();
    } catch (error) {
      release();
      throw error;
    }
    if (result.done) {
      release();
      return { done: true, value: undefined };
    }
    return { done: false, value: result.value as T };
  };
  const stop = async (value: unknown) => {
    if (!finished) {
      const cancelled = preventCancel ? undefined : reader.cancel(value);
      release();
      await cancelled;
    }
    return { done: true as const, value };
  };

  return {
    next: () => inTurn(read),
    return: (value?: unknown) => inTurn(() => stop(value)),
    [Symbol.asyncIterator]() {
      return this;
    },
  };
}

export function installPdfPolyfills(): void {
  if (typeof ReadableStream === "function") {
    const proto = ReadableStream.prototype as unknown as { values?: unknown; [Symbol.asyncIterator]?: unknown };
    if (typeof proto[Symbol.asyncIterator] !== "function") {
      const iterate = typeof proto.values === "function" ? proto.values : values;
      if (typeof proto.values !== "function") define(proto, "values", iterate);
      define(proto, Symbol.asyncIterator, iterate);
    }
  }

  const promise = Promise as unknown as { withResolvers?: unknown };
  if (typeof promise.withResolvers !== "function") {
    define(Promise, "withResolvers", function withResolvers(this: PromiseConstructor) {
      let resolve!: (value: unknown) => void;
      let reject!: (reason?: unknown) => void;
      const made = new this((yes, no) => {
        resolve = yes;
        reject = no;
      });
      return { promise: made, resolve, reject };
    });
  }

  const signals = AbortSignal as unknown as { any?: unknown };
  if (typeof signals.any !== "function") {
    define(AbortSignal, "any", (list: Iterable<AbortSignal>) => {
      const controller = new AbortController();
      const inputs = [...list];
      const first = inputs.find((signal) => signal.aborted);
      if (first) controller.abort(first.reason);
      else {
        for (const signal of inputs) {
          // Dropped with the rest once the combined signal has aborted.
          signal.addEventListener("abort", () => controller.abort(signal.reason), { once: true, signal: controller.signal });
        }
      }
      return controller.signal;
    });
  }

  const buffer = ArrayBuffer.prototype as unknown as { transferToFixedLength?: unknown };
  if (typeof buffer.transferToFixedLength !== "function") {
    // A copy: the original is not detached, which no caller here relies on.
    define(ArrayBuffer.prototype, "transferToFixedLength", function (this: ArrayBuffer, length = this.byteLength) {
      const out = new ArrayBuffer(length);
      new Uint8Array(out).set(new Uint8Array(this, 0, Math.min(length, this.byteLength)));
      return out;
    });
  }
}

installPdfPolyfills();
