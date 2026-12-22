/**
 * The Chat's way back to an earlier prompt (`openCodeRewind`) driven against a
 * real OpenCode in a private tmux server. Started by
 * `scripts/verify-cli/opencode/rewind.py`, which passes the server's socket in
 * `VERIFY_TMUX_SOCK` and the target as JSON in `VERIFY_TARGET`; without them
 * this probe does nothing. `VERIFY_RESULT` gets the answer, the keys and each
 * different screen the walk read.
 */
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { expect, it } from "vitest";

import { openCodeRewind } from "../../../mobile-web/src/terminal/rewind/opencode";

const sock = process.env.VERIFY_TMUX_SOCK;
const tmux = (...args: string[]) => execFileSync("tmux", ["-L", sock ?? "", ...args], { encoding: "utf8" });

it.skipIf(!sock || !process.env.VERIFY_TARGET)("walks back through the real /fork", async () => {
  const log: { key?: string; rows?: string[] }[] = [];
  let last = "";
  const driver = {
    rows: () => {
      const screen = tmux("capture-pane", "-p", "-t", "p").replace(/\n$/, "");
      if (screen !== last) log.push({ rows: screen.split("\n") });
      last = screen;
      return screen.split("\n");
    },
    key: async (key: string) => {
      log.push({ key });
      tmux("send-keys", "-t", "p", "-H", ...Array.from(Buffer.from(key, "utf8"), (byte) => byte.toString(16).padStart(2, "0")));
      return true;
    },
  };
  const started = Date.now();
  const result = await openCodeRewind!(driver, JSON.parse(process.env.VERIFY_TARGET!));
  writeFileSync(process.env.VERIFY_RESULT!, JSON.stringify({ result, ms: Date.now() - started, log }));
  expect(result).toBeTruthy();
}, 120_000);
