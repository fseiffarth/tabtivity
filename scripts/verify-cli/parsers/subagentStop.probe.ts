/**
 * The Chat's subagent stop (`stopOpenCodeSubagent`) driven against a real
 * OpenCode in a private tmux server. Started by
 * `scripts/verify-cli/opencode/subagent_stop.py <label> <bin> <port> walk`,
 * which holds two subagents and passes the server's socket in
 * `VERIFY_TMUX_SOCK`; without it this probe does nothing.
 */
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { expect, it } from "vitest";

import { stopOpenCodeSubagent } from "../../../mobile-web/src/terminal/openCodeSubagents";

const sock = process.env.VERIFY_TMUX_SOCK;
const tmux = (...args: string[]) => execFileSync("tmux", ["-L", sock ?? "", ...args], { encoding: "utf8" });

it.skipIf(!sock)("stops the named subagent through the real panel", async () => {
  const driver = {
    rows: () => tmux("capture-pane", "-p", "-t", "p").split("\n"),
    key: async (key: string) => {
      tmux("send-keys", "-t", "p", "-H", ...Array.from(Buffer.from(key, "utf8"), (byte) => byte.toString(16).padStart(2, "0")));
      await new Promise((resolve) => setTimeout(resolve, 120));
      return true;
    },
  };
  const result = await stopOpenCodeSubagent(driver, { role: "general", task: process.env.VERIFY_TARGET ?? "child0" });
  if (process.env.VERIFY_RESULT) writeFileSync(process.env.VERIFY_RESULT, JSON.stringify({ result, after: driver.rows() }));
  expect(result).toBe("stopped");
});
