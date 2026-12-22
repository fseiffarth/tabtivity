/** The polyfills an older WebKit needs under pdf.js (`pdfPolyfills.ts`): each
 *  native built-in is taken away, installed again, and used. */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("pdfjs-dist", () => import("../helpers/realPdfjs"));

import * as pdfjs from "pdfjs-dist";
import { onePagePdf } from "../helpers/pdfFixture";
import { installPdfPolyfills } from "../../lib/viewers/pdfPolyfills";

type Proto = Record<PropertyKey, unknown>;
const restores: (() => void)[] = [];

function remove(target: object, ...keys: PropertyKey[]): void {
  for (const key of keys) {
    const was = Object.getOwnPropertyDescriptor(target, key);
    delete (target as Proto)[key];
    restores.push(() => {
      if (was) Object.defineProperty(target, key, was);
      else delete (target as Proto)[key];
    });
  }
}

afterEach(() => {
  while (restores.length) restores.pop()!();
});

const stream = <T,>(chunks: T[], cancel = vi.fn()) =>
  new ReadableStream<T>({
    start(c) {
      chunks.forEach((x) => c.enqueue(x));
      c.close();
    },
    cancel,
  });

const iterate = (s: ReadableStream<unknown>) =>
  (s as unknown as AsyncIterable<unknown>)[Symbol.asyncIterator]() as AsyncIterator<unknown> & {
    return(v?: unknown): Promise<IteratorResult<unknown>>;
  };

describe("pdf.js polyfills", () => {
  function withoutStreamIteration() {
    remove(ReadableStream.prototype, Symbol.asyncIterator, "values");
    installPdfPolyfills();
  }

  it("lets the real getTextContent read a page", async () => {
    withoutStreamIteration();
    const task = pdfjs.getDocument({ data: onePagePdf("Hello old Mac") });
    const doc = await task.promise;
    const content = await (await doc.getPage(1)).getTextContent();
    expect(content.items.map((i) => ("str" in i ? i.str : "")).join("")).toBe("Hello old Mac");
    await task.destroy();
  });

  it("serialises overlapping next() calls and releases the lock at the end", async () => {
    withoutStreamIteration();
    const s = stream([1, 2]);
    const it_ = iterate(s);
    const all = await Promise.all([it_.next(), it_.next(), it_.next(), it_.next()]);
    expect(all.map((r) => [r.done, r.value])).toEqual([[false, 1], [false, 2], [true, undefined], [true, undefined]]);
    expect(s.locked).toBe(false);
  });

  it("cancels on return() unless preventCancel", async () => {
    withoutStreamIteration();
    const cancel = vi.fn();
    const s = stream([1, 2], cancel);
    for await (const n of s as unknown as AsyncIterable<number>) if (n > 0) break;
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(s.locked).toBe(false);

    const kept = vi.fn();
    const other = stream([1, 2], kept);
    const values = (other as unknown as { values(o: object): AsyncIterable<number> }).values({ preventCancel: true });
    for await (const n of values) if (n > 0) break;
    expect(kept).not.toHaveBeenCalled();
    expect(other.locked).toBe(false);
  });

  it("releases the lock when the stream errors", async () => {
    withoutStreamIteration();
    const s = new ReadableStream({ start: (c) => c.error(new Error("broken")) });
    const it_ = iterate(s);
    await expect(it_.next()).rejects.toThrow("broken");
    expect(s.locked).toBe(false);
    expect((await it_.next()).done).toBe(true);
  });

  it("supplies the Safari 17.4 built-ins", async () => {
    remove(Promise, "withResolvers");
    remove(AbortSignal, "any");
    remove(ArrayBuffer.prototype, "transferToFixedLength");
    installPdfPolyfills();
    const P = Promise as unknown as { withResolvers<T>(): { promise: Promise<T>; resolve(v: T): void } };
    const made = P.withResolvers<number>();
    made.resolve(3);
    await expect(made.promise).resolves.toBe(3);

    const one = new AbortController();
    const two = new AbortController();
    const any = (AbortSignal as unknown as { any(s: AbortSignal[]): AbortSignal }).any([one.signal, two.signal]);
    two.abort("why");
    expect([any.aborted, any.reason]).toEqual([true, "why"]);

    const buf = new Uint8Array([1, 2, 3, 4]).buffer as unknown as { transferToFixedLength(n: number): ArrayBuffer };
    expect([...new Uint8Array(buf.transferToFixedLength(2))]).toEqual([1, 2]);
  });
});
