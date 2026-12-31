"""How long OpenCode's box takes to show words written right behind a box reset.

    python scripts/verify-cli/opencode/reset_lag.py <label> <opencode> <port>

The Chat writes `openCodeBoxReset()` (32 lines, 98 keys), the prompt 24 ms
later and Enter 200 ms after that. Prints the milliseconds until the words are
on screen behind the full reset, behind a 4-line one and behind the bare line
reset. Over 200 the Enter arrives first, and OpenCode puts a paste in the box
after the key that follows it: the prompt stays unsent. Offline, about 30 s.
"""
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import oc  # noqa: E402
from oc import common  # noqa: E402

if len(sys.argv) < 4:
    sys.exit(__doc__)
label, binp, port = sys.argv[1], common.binary(sys.argv[2]), int(sys.argv[3])
LINE, END = "\x05\x15\x7f", "\x01\x0b"
out = common.out_dir("opencode", label, "reset-lag")
name = f"h-reset-lag-{int(time.time())}"
home, work = common.out_dir("opencode", label, name), common.out_dir("opencode", label, name, "work")
env, _live = oc.home_env(home, oc.stub_config(port))
stub = common.start_stub("stub_openai.py", port, os.path.join(out, "stub.jsonl"))
t = common.Tui(out, [binp, "--standalone"], work, env)


def shown(words, secs=8):
    start = time.time()
    while time.time() - start < secs:
        if words in t.plain():
            return round((time.time() - start) * 1000)
    return None


try:
    if not t.wait("Build · stub", 60):
        sys.exit("the stub's model never came up")
    time.sleep(3)
    for n in range(4):
        for what, lines in (("32 lines", 32), ("4 lines", 4), ("line reset", 0)):
            words = f"KQ{n}{lines}X"
            t.write(END)
            time.sleep(1.2)
            t.write(LINE * lines + END)
            time.sleep(0.024)
            t.write(f"\x1b[200~{words}\x1b[201~")
            print(f"{label} {what:10} {shown(words)} ms", flush=True)
finally:
    t.close()
    stub.terminate()
