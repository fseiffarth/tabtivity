"""Windows: whether OpenCode submits a Chat prompt whose words and Enter it reads in one go.

    python scripts/verify-cli/opencode/stall_send.py <label> <opencode.exe> <port> [stall-secs] [cr|key|space ...]

The OpenCode twin of claude/conpty_send.py. The TUI process is suspended
(`stall-secs`, default 0.6; 0 = not) while the Chat's writes go in (the box
reset, one bracketed paste, Enter 200 ms later), as when it is busy for longer
than the submit gap. `cr` submits with a carriage return, `key` with `CSI 13 u`.
`typed-cr` sends the words unbracketed. Prints, per prompt, whether it reached the
stub model and, if not, whether a second Enter sent it. Offline, scratch home.
"""
import ctypes
import os
import sys
import threading
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import oc  # noqa: E402
from oc import common  # noqa: E402

if len(sys.argv) < 4:
    sys.exit(__doc__)
label, binp, port = sys.argv[1], common.binary(sys.argv[2]), int(sys.argv[3])
stall = float(sys.argv[4]) if len(sys.argv) > 4 else 0.6
ways = sys.argv[5:] or ["cr", "key", "typed-cr"]
RESET = "\x05\x15\x7f" * 32 + "\x01\x0b"
CASES = {"short": "Say {k}", "long": "words " * 30 + "{k}", "multi": "one\ntwo\n{k}", "slash": "/new"}
out = common.out_dir("opencode", label, "stall-send")
home = common.out_dir("opencode", label, f"h-stall-{int(time.time())}")
work = common.out_dir("opencode", label, os.path.basename(home), "work")
env, _ = oc.home_env(home, oc.stub_config(port))
log = os.path.join(out, "stub.jsonl")
if os.path.exists(log):
    os.remove(log)
stub = common.start_stub("stub_openai.py", port, log)
t = common.Tui(out, [binp, "--standalone"], work, env)


def hold(secs):
    nt = ctypes.windll.ntdll
    nt.NtSuspendProcess(t.pty.process)
    threading.Timer(secs, lambda: nt.NtResumeProcess(t.pty.process)).start()


def arrived(key):
    return any(key in r.get("prompt", "") for r in oc.reqs(log))


try:
    # Not before the stub's model is up: a prompt sent earlier opens the provider
    # picker, whose next Enters start a real sign-in in the user's browser.
    ready = t.wait("Build · stub", 60)
    print(label, "ready", ready, flush=True)
    time.sleep(3)
    n = 0
    for way, case, text in [(w, c, x) for w in (ways if ready else []) for c, x in CASES.items()]:
        if any(x in t.plain() for x in ("Connect an integration", "Enter code:")):
            sys.exit("the provider picker is open: stopped before any key could start a sign-in")
        n += 1
        key = f"KEY{n}Z"
        words = text.format(k=key)
        t.write(RESET)
        time.sleep(0.5)
        if stall:
            hold(stall)
        t.write(words if way == "typed-cr" else f"\x1b[200~{words}\x1b[201~")
        time.sleep(0.2)
        t.write("\x1b[13u" if way == "key" else "\r")

        def ok():
            return "Ask anything" in t.plain() if case == "slash" else arrived(key)
        end = time.time() + 5
        while time.time() < end and not ok():
            time.sleep(0.1)
        state = "ok"
        if not ok():
            t.cap(f"stuck-{way}-{case}")
            t.write("\r")
            time.sleep(2)
            state = "STUCK (a second Enter sent it)" if ok() else "STUCK"
        print(f"{label} stall={stall} {way:8} {case:5} {state}", flush=True)
        time.sleep(1.2)
finally:
    t.close()
    stub.terminate()
