"""What the opt-in `usageIndicators` setting (1.5.28) draws, offline against the stub.

    python3 scripts/verify-cli/antigravity/usage.py <label> <bin> <port> [cols] [rows]
    → tmp/verify-cli/antigravity/<label>/usage-{off,all}/frame*.esc

Two launches on fresh homes, same turn: `usageIndicators` unset (the default,
which the app's readers are built on) and `["context","quota","reset"]` written
into `settings.json` before launch. Frames: `idle`, `working` (a held turn), `queued` (a prompt typed over it),
`after_turn`, `model`. Prints the footer row, the divider row under
the input box (`ctx 420k/1M`), the rows with `quota`/`reset`, and what `/model`
shows, so a release that moves the footer or divider under a user who turned
the setting on is seen. Frames feed `parsers/frames.probe.ts`.
"""
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from agy import Agy, common  # noqa: E402

label, binp, port = sys.argv[1], common.binary(sys.argv[2]), int(sys.argv[3])
cols = int(sys.argv[4]) if len(sys.argv) > 4 else 100
rows = int(sys.argv[5]) if len(sys.argv) > 5 else 30
for n, (name, indicators) in enumerate([("off", None), ("all", ["context", "quota", "reset"])]):
    home = common.out_dir("antigravity", label, f"h-usage-{name}")
    if indicators:
        cfg = os.path.join(home, ".gemini", "antigravity-cli")
        os.makedirs(cfg, exist_ok=True)
        common.write_json(os.path.join(cfg, "settings.json"), {"modelProvider": "gemini", "usageIndicators": indicators})
    r = Agy(label, f"usage-{name}", port + n, binp, size=(cols, rows), home=home)
    try:
        r.first_run()
        r.wait("? for shortcuts")
        time.sleep(2)
        r.cap("idle")
        r.type("STUB:SLOW 8 hold")
        r.keys("Enter")
        time.sleep(3)
        r.cap("working")
        r.type("queued while working")
        r.keys("Enter")
        time.sleep(1)
        r.cap("queued")
        r.wait("stub answer done", 30)
        time.sleep(6)
        r.cap("after_turn")
        lines = r.plain().splitlines()
        print(label, name, "footer", [ln.strip() for ln in lines if "for shortcuts" in ln])
        print(label, name, "tail", [ln.rstrip() for ln in lines if ln.strip()][-5:])
        print(label, name, "usage rows", [ln.strip() for ln in lines if "ctx" in ln or "quota" in ln.lower() or "reset" in ln.lower()])
        r.type("/model")
        r.keys("Enter")
        time.sleep(1.5)
        r.cap("model")
        print(label, name, "model", [ln.strip() for ln in r.plain().splitlines() if "Switch Model" in ln or "current" in ln or "Effort" in ln])
        r.keys("Escape")
    finally:
        r.close()
