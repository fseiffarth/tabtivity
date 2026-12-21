// The model parse Worker (a same-origin worker, built by Vite from
// `new Worker(new URL("./parseWorker.ts", import.meta.url))` in `parse.ts`).
// One worker per parse: it answers its one request and the page terminates it.
// All the logic is `handleParse` (`serve` is the message glue); nothing imports
// this file. `workerLockdown` is imported first so the network globals are gone
// before three or a loader is evaluated.

import "./workerLockdown";
import { serve, type WorkerScope } from "./parseHandler";

serve(self as unknown as WorkerScope);
