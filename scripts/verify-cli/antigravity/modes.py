"""Antigravity's Shift+Tab permission-mode cycle: what each press draws, and when.

    python3 scripts/verify-cli/antigravity/modes.py <label> <bin> <port> [cols] [agy args...]
    → tmp/verify-cli/antigravity/<label>/modes<cols>/*.esc

Eight legacy backtabs from the idle prompt, the bottom rows printed 0.1 s,
0.34 s (the phone's wait per press) and 1.5 s after each.
"""
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from agy import Agy, common  # noqa: E402

label, binp, port = sys.argv[1], common.binary(sys.argv[2]), int(sys.argv[3])
cols = int(sys.argv[4]) if len(sys.argv) > 4 else 80
r = Agy(label, f"modes{cols}", port, binp, args=sys.argv[5:], size=(cols, 40))


def bottom():
    return [ln.rstrip() for ln in r.plain().splitlines() if ln.strip()][-5:]


try:
    r.first_run()
    r.wait("? for shortcuts")
    time.sleep(2.5)
    r.cap("idle")
    print("idle", *bottom(), sep="\n  |")
    for press in range(1, 9):
        r.keys("BTab")
        at = time.time()
        for wait in (0.1, 0.34, 1.5):
            time.sleep(max(0, at + wait - time.time()))
            print(f"press {press} +{wait}s", *bottom(), sep="\n  |")
        r.cap(f"press{press}")
finally:
    r.close()
