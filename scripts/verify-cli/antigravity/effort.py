"""What a launch with `--effort <word>` shows, offline against the stub.

    python3 scripts/verify-cli/antigravity/effort.py <label> <bin> <port> [word ...]
    → tmp/verify-cli/antigravity/<label>/effort-<word>/frame*.esc

For each word (default `none low high`) it runs `agy --model gemini-3.1-pro-high
--effort <word>` on a fresh home, answers the first-run screens, takes one
turn and prints the footer row, the first rows of any error, and what `/model`
then shows for the effort slider. 1.5.27 added `none` to `--effort`'s words
(`--help` only); the footer row is what the app's footer readers must word.
"""
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from agy import Agy, common  # noqa: E402

label, binp, port = sys.argv[1], common.binary(sys.argv[2]), int(sys.argv[3])
words = sys.argv[4:] or ["none", "low", "high"]
for n, word in enumerate(words):
    r = Agy(label, f"effort-{word}", port + n, binp, args=["--model", "gemini-3.1-pro-high", "--effort", word])
    try:
        r.first_run()
        time.sleep(4)
        r.cap("idle")
        r.type("hello")
        r.keys("Enter")
        try:
            r.wait("stub answer done", 12)
        except Exception:
            pass
        time.sleep(1.5)
        r.cap("after_turn")
        rows = [ln.strip() for ln in r.plain().splitlines() if ln.strip()]
        print(label, word, "footer", [ln for ln in rows if "for shortcuts" in ln])
        print(label, word, "tail", rows[-6:])
        r.type("/model")
        r.keys("Enter")
        time.sleep(1.5)
        r.cap("model")
        print(label, word, "model", [ln for ln in r.plain().splitlines() if "Effort" in ln or "current" in ln])
    finally:
        r.close()
