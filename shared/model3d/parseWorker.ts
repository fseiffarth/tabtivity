// The model parse Worker (a same-origin module worker, built by Vite from
// `new Worker(new URL("./parseWorker.ts", import.meta.url), { type: "module" })`
// in `parse.ts`). One worker per parse: it answers its one request and the page
// terminates it. All the logic is `handleParse`; this file is only the
// message glue, and nothing imports it.

import { handleParse } from "./parseHandler";
import type { WireRequest } from "./wire";

interface WorkerScope {
  onmessage: ((event: { data: unknown }) => void) | null;
  postMessage(message: unknown, transfer: ArrayBuffer[]): void;
}

const scope = self as unknown as WorkerScope;

scope.onmessage = (event) => {
  void handleParse(event.data as WireRequest).then(({ reply, transfer }) => scope.postMessage(reply, transfer));
};
