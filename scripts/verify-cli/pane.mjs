// The pane a TypeScript walk drives, for the *_walk.mjs and *.probe.ts files.
// `tmuxOn(sock)` runs one tmux command on that private server. On Windows
// `sock` is the URL `conpty.WinTui.sock` serves, which answers the two commands
// the walks use (`capture-pane -p`, `send-keys -H|-l`). Synchronous, as the
// walks' `rows()` is.
import { execFileSync } from "node:child_process";

export function tmuxOn(sock) {
  if (!/^http:/u.test(sock)) return (...args) => execFileSync("tmux", ["-L", sock, ...args], { encoding: "utf8" });
  return (...args) => execFileSync("curl", ["-sS", "--fail", "--noproxy", "*", "--data-binary", "@-", sock],
    { encoding: "utf8", input: JSON.stringify(args) });
}
