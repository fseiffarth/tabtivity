"""Windows: which characters of a paste a CLI's input box loses behind a pseudoconsole.

    python scripts/verify-cli/conpty_chars.py antigravity|opencode|cursor <label> <bin> <port>

Pastes each character between ASCII marks, as the Chat pastes a prompt, and
prints the ones the box does not show: once as plain UTF-8, once with every
non-ASCII character as win32-input-mode key records (`CSI Vk;Sc;Uc;Kd;Cs;Rc _`).
Nothing is submitted. The console's code page decides, so it is printed too.
"""
import ctypes
import os
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [HERE, os.path.join(HERE, "antigravity"), os.path.join(HERE, "opencode")]
import common  # noqa: E402
from conpty import key_records  # noqa: E402

if len(sys.argv) < 5:
    sys.exit(__doc__)
cli, label, binp, port = sys.argv[1], sys.argv[2], common.binary(sys.argv[3]), int(sys.argv[4])
CHARS = "äß€éñ„“”‘’–—…→•─│✓日ł😀"


stub = session = None
if cli == "antigravity":
    from agy import Agy
    t = Agy(label, "chars", port, binp, size=(120, 30), home=common.out_dir(cli, label, f"h-chars-{int(time.time())}"))
    t.first_run()
    ready, clear = t.wait("? for shortcuts", 60), ("C-a", "C-k")
elif cli == "cursor":
    sys.path.insert(0, os.path.join(HERE, "cursor"))
    from stub_round import READY, Session
    session = Session(label, binp, "chars")
    session.start()
    t = session.tui
    ready, clear = t.wait(READY, 60), ("C-u",)
else:
    import oc
    home = common.out_dir(cli, label, f"h-chars-{int(time.time())}")
    env, _ = oc.home_env(home, oc.stub_config(port))
    stub = common.start_stub("stub_openai.py", port, os.path.join(common.out_dir(cli, label, "chars"), "stub.jsonl"))
    t = common.Tui(common.out_dir(cli, label, "chars"), [binp, "--standalone"],
                   common.out_dir(cli, label, os.path.basename(home), "work"), env, size=(120, 30))
    ready, clear = t.wait("Build · stub", 60), ("C-u",)
try:
    print(cli, label, "ready", ready, "| OEM code page", ctypes.windll.kernel32.GetOEMCP())
    time.sleep(3)
    for way, enc in (("plain", str), ("win32", key_records)) if ready else ():
        lost = ""
        for at in range(0, len(CHARS), 7):
            part = CHARS[at:at + 7]
            t.write("\x1b[200~" + "".join(f"q{at + i:02d}{enc(c)}z" for i, c in enumerate(part)) + "\x1b[201~")
            t.wait(f"q{at + len(part) - 1:02d}", 10)
            time.sleep(1.5)
            seen = t.plain()
            lost += "".join(c for i, c in enumerate(part) if f"q{at + i:02d}{c}" not in seen)
            t.cap(f"{way}_{at}")
            t.keys(*clear)
            time.sleep(1)
        print(cli, label, way, "lost:", " ".join(lost) or "none", flush=True)
finally:
    t.close()
    if stub:
        stub.terminate()
