"""How long OpenCode needs between a pasted Chat prompt and its Enter (Windows).

    python scripts/verify-cli/opencode/submit_gap.py <label> <opencode> <port> old|new [gap ...]

Writes a box reset (`old`: `openCodeBoxReset`; `new`: the four keys the app's
`session_host::console_input` makes of it on Windows), the prompt, and Enter after
each gap (seconds, default 0.2 0.8 1.5). The picture goes first in a fresh process:
the first one is the slow one. Prints `Y`/`n` per round: the prompt went out, the
picture with it (`[Image 1]`), `/new` ran. Offline, one to two minutes.
"""
import os
import struct
import sys
import time
import zlib

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import oc  # noqa: E402
from oc import common  # noqa: E402

if len(sys.argv) < 5:
    sys.exit(__doc__)
label, binp, port, which = sys.argv[1], common.binary(sys.argv[2]), int(sys.argv[3]), sys.argv[4]
GAPS = [float(x) for x in sys.argv[5:]] or [0.2, 0.8, 1.5]
name = f"h-gap-{which}-{int(time.time())}-{port}"
out = common.out_dir("opencode", label, f"gap-{which}-{port}")
home, work = common.out_dir("opencode", label, name), common.out_dir("opencode", label, name, "work")
SHOT = f".{common.SLUG}/inbox/20261126-100000-shot.png"
RESET = {"old": "\x05\x15\x7f" * 32, "new": "\x1b[1;2F\x7f\x1b[1;2H\x7f"}[which] + "\x01\x0b"


def chunk(kind, data):
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))


def noise_png(path, w=900, h=700):
    raw = b"".join(b"\0" + os.urandom(w * 3) for _ in range(h))
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as f:
        f.write(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0))
                + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b""))


def paste(text):
    return f"\x1b[200~{text}\x1b[201~"


def until(done, secs):
    end = time.time() + secs
    while time.time() < end:
        if done():
            return True
        time.sleep(0.1)
    return False


noise_png(os.path.join(work, *SHOT.split("/")))
env, _ = oc.home_env(home, oc.stub_config(port))
log = os.path.join(out, "stub.jsonl")
if os.path.exists(log):
    os.remove(log)
stub = common.start_stub("stub_openai.py", port, log)
t = common.Tui(out, [binp, "--standalone"], work, env)
got = {}
try:
    if not t.wait("Build · stub", 60):
        sys.exit("the stub's model never came up")
    time.sleep(3)
    n = 0
    for _ in range(3):
        for gap in GAPS:
            for case in ("picture", "plain", "/new"):
                n += 1
                key = f"KEY{n}Z"
                t.write(RESET)
                time.sleep(0.024)
                t.write(paste({"picture": f"say {key} @{SHOT} ", "plain": f"say {key}", "/new": "/new"}[case]))
                if case == "picture":
                    time.sleep(0.024)
                    t.write(paste(SHOT))
                time.sleep(gap)
                t.write("\r")

                def sent():
                    if case == "/new":
                        return "Ask anything" in t.plain()
                    return any(key in r.get("prompt", "") and (case == "plain" or "[Image 1]" in r["prompt"]) for r in oc.reqs(log))
                ok = until(sent, 4)
                got.setdefault((case, gap), []).append("Y" if ok else "n")
                if not ok:
                    t.write("\r")
                    time.sleep(1)
                time.sleep(0.7)
    for (case, gap), marks in sorted(got.items()):
        print(label, which, case, gap, "".join(marks), flush=True)
finally:
    t.close()
    stub.terminate()
