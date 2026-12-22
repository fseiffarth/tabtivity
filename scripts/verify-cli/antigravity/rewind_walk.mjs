// Runs the app's own walk (mobile-web/src/terminal/rewind/antigravity.ts) on a
// private tmux pane, for rewind.py edit:
//   node rewind_walk.mjs <tmux socket> <target JSON {text, later}> <log.jsonl>
// Prints the walk's result; the log gets each key with the screen it met.
import { Buffer } from "node:buffer";
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { rolldown } from "rolldown";

const [socket, target, log] = process.argv.slice(2);
const bundle = await rolldown({ input: fileURLToPath(import.meta.resolve("../../../mobile-web/src/terminal/rewind/antigravity.ts")) });
const { output } = await bundle.generate({ format: "esm" });
const { antigravityRewind } = await import(`data:text/javascript;base64,${Buffer.from(output[0].code).toString("base64")}`);
const tmux = (...args) => execFileSync("tmux", ["-L", socket, ...args], { encoding: "utf8" });
const rows = () => tmux("capture-pane", "-p", "-t", "p").replace(/\n$/u, "").split("\n");
const started = Date.now();
const result = await antigravityRewind({
  rows,
  key: async (key) => {
    appendFileSync(log, `${JSON.stringify({ at: Date.now() - started, key, rows: rows() })}\n`);
    tmux("send-keys", "-t", "p", "-H", ...[...Buffer.from(key)].map((byte) => byte.toString(16)));
    return true;
  },
}, JSON.parse(target));
process.stdout.write(`${JSON.stringify({ ...result, ms: Date.now() - started })}\n`);
