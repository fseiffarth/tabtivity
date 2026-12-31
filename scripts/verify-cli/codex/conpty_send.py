"""Windows: whether Codex submits a prompt typed the way the Chat types it.

    python scripts/verify-cli/codex/conpty_send.py <port> <codex.exe> <label> [fixed|plain] [reps]
    → tmp/verify-cli/codex/<label>/conpty_send-<pid>/, one line per prompt

Codex runs in a pseudoconsole in a scratch home against `stub_openai.py`, no
login, no paid turn; its own rollout says what was submitted, and when. `plain`
sends what a terminal gets (bracketed paste, Enter 200 ms later), `fixed`
(default) what `session_mux::codex_console` makes of it. Expected on 0.180.0:
`fixed` submits every prompt unaltered. `plain` depends on the process: some take
a paste whole and pass; others read it a character at a time (submits take
seconds) and leave `line` in the box (STUCK) or drop line breaks (ALTERED), so
start several. Stops itself after about a minute. Set PYTHONUTF8=1.
"""
import datetime
import glob
import json
import os
import shutil
import sys
import time

sys.path[:0] = [os.path.dirname(os.path.abspath(__file__)), os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")]
import common  # noqa: E402
import conpty  # noqa: E402
from turn_hooks import Home  # noqa: E402

TEXTS = {"short": "{k} say hi", "line": "{k} please look at the failing test and tell me why it fails on Windows only, then fix it",
         "multi": "{k} one\ntwo\n\nthree four", "long": "{k} " + "padding words here " * 20 + "end"}
RUN_SECS, SUBMIT_SECS = 50, 20


def writes(text, fixed):
    if fixed:
        return ["\x01\x0b", "\x1b[200~" + text.replace("\n", "\x1b\r") + "\x1b[201~", "\x1b[F\r"]
    return ["\x01\x0b", f"\x1b[200~{text}\x1b[201~", "\r"]


def submitted(home):
    """Every user message of the rollouts → when it was recorded."""
    out = {}
    for path in glob.glob(os.path.join(home.codex, "sessions", "**", "*.jsonl"), recursive=True):
        with open(path, encoding="utf8") as f:
            for line in f:
                try:
                    rec = json.loads(line)
                except ValueError:
                    continue  # still being written
                p = rec.get("payload", {})
                if p.get("type") == "message" and p.get("role") == "user":
                    stamp = datetime.datetime.fromisoformat(rec["timestamp"].replace("Z", "+00:00")).timestamp()
                    out["".join(c.get("text", "") for c in p["content"])] = stamp
    return out


def wait_for(found, secs):
    end = time.time() + secs
    while time.time() < end:
        got = found()
        if got:
            return got
        time.sleep(0.05)
    return None


def main():
    if len(sys.argv) < 4:
        sys.exit(__doc__)
    port, binp, label = int(sys.argv[1]), common.binary(sys.argv[2]), sys.argv[3]
    fixed = sys.argv[4:5] != ["plain"]
    reps = int(sys.argv[5]) if len(sys.argv) > 5 else 2
    base = common.out_dir("codex", label, f"conpty_send-{os.getpid()}")
    home = Home(base, port)
    home.write(os.path.join(base, "dump"), [], [])
    with open(home.config) as f:
        config = f.read().replace(f'"{home.work}"', f"'{home.work}'")  # backslashes: a literal key
    with open(home.config, "w") as f:
        f.write(config)
    drop = (common.ENV_PREFIX, common.LEGACY_ENV_PREFIX, "CLAUDE", "ANTHROPIC", "CODEX")
    env = {k: v for k, v in os.environ.items() if not k.upper().startswith(drop)}
    env.update(home.env())
    out, pty = bytearray(), None

    def data(chunk):
        out.extend(chunk)
        if b"\x1b[6n" in chunk:
            pty.write("\x1b[1;1R")
        if b"\x1b[c" in chunk:
            pty.write("\x1b[?1;2c")

    sys.executable = shutil.which("python")  # the Store Python's own path does not start
    stub = common.start_stub("stub_openai.py", port, os.path.join(base, "stub.jsonl"))
    start, n = time.time(), 0
    try:
        # Without its plugins, which it clones into every new home.
        pty = conpty.ConPty([binp, "--no-daemon", "--yolo", "-c", "features.plugins=false"], home.work, env, 110, 40, data, lambda code: None)
        wait_for(lambda: b"shortcuts" in out, 20)
        time.sleep(1.5)
        # A prompt sent while Codex still starts only waits: let one through.
        pty.write("warmup")
        time.sleep(1)
        pty.write("\r")
        if not wait_for(lambda: any("warmup" in m for m in submitted(home)), 25):
            sys.exit(f"{label}: Codex did not start, see {base}")
        time.sleep(3)
        for case, text in list(TEXTS.items()) * reps:
            if time.time() - start > RUN_SECS:
                print(label, "(out of time)", flush=True)
                break
            key, n = f"K{n}Z", n + 1
            text = text.format(k=key)
            for write, gap in zip(writes(text, fixed), (0.08, 0.2, 0)):
                pty.write(write)
                time.sleep(gap)
            sent = time.time()
            got = wait_for(lambda: next((m for m in submitted(home).items() if key in m[0]), None), SUBMIT_SECS)
            verdict = "STUCK" if not got else f"{'ok' if got[0].strip() == text else f'ALTERED {got[0][:60]!r}'} after {max(0, got[1] - sent):.1f} s"
            print(label, "fixed" if fixed else "plain", f"{case}: {verdict}", flush=True)
            time.sleep(0.8)
    finally:
        stub.terminate()
        if pty:
            pty.close()
        with open(os.path.join(base, "out.bin"), "wb") as f:
            f.write(out)


if __name__ == "__main__":
    main()
