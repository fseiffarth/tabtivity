"""Antigravity's Agent View (1.6.0+): what it draws and what it does to the footer, offline.

    python3 -I scripts/verify-cli/antigravity/agentview.py <label> <bin> <port> [cols] [rows]
    → tmp/verify-cli/antigravity/<label>/agentview<cols>/*.esc, stub.jsonl

Agent View is a full-screen list of conversations beside the live one. The app
passes no `agentview`, never sends Alt+[ / Alt+], and leaves `agentViewOnStart`
(a `settings.json` key, off by default) alone, so this only shows what a user
who turned it on in their own tab gets. Three launches on the stub (a dummy key):

* `idle`    a bare launch, one turn, the idle footer (`idle`); Alt+[ (`av_open`);
            Alt+] twice (`av_next1`, `av_next2`: list-only, split, conversation-only);
            Esc back (`av_back`) with the footer the readers rely on;
* `needs`   the same launch with a `run_command` waiting on its approval (the
            stub forces it): the footer's `⚑ 1 needs you · alt+[ agents` tail beside the
            model (`needs_footer`, what `antigravityFooter` must read past), then Alt+[ on
            it (`needs_av`: the `Needs you` section with the approval inline), then Esc and
            an answer (`needs_done`);
* `direct`  `agy agentview` on the home that now holds the conversation (`direct`);
* `onstart` `settings.json` `"agentViewOnStart": true`, a bare launch (`onstart`).

Prints, per frame, whether `? for shortcuts` (the footer's left edge) is on screen.
Frames feed parsers/frames.probe.ts. <bin> must be a read-only copy (agy.py says why).
"""
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from agy import Agy, common  # noqa: E402

if len(sys.argv) < 4:
    sys.exit(__doc__)
label, binp, port = sys.argv[1], common.binary(sys.argv[2]), int(sys.argv[3])
cols = int(sys.argv[4]) if len(sys.argv) > 4 else 100
rows = int(sys.argv[5]) if len(sys.argv) > 5 else 32
name = f"agentview{cols}"


def shot(r, tag):
    f = r.cap(tag)
    print(f"{label} {cols}x{rows} {tag}: footer={'? for shortcuts' in f}")


r = Agy(label, name, port, binp, size=(cols, rows))
home = r.home
try:
    r.first_run()
    r.wait("? for shortcuts", 30)
    time.sleep(1)
    r.type("hello agent view")
    r.keys("Enter")
    r.wait("stub answer done", 30)
    time.sleep(1)
    shot(r, "idle")
    r.keys("M-[")
    time.sleep(3)
    shot(r, "av_open")
    r.keys("M-]")
    time.sleep(1.5)
    shot(r, "av_next1")
    r.keys("M-]")
    time.sleep(1.5)
    shot(r, "av_next2")
    r.keys("Escape")
    time.sleep(2)
    shot(r, "av_back")
    import json
    cmd = json.dumps({"CommandLine": "echo approved > approved.out", "toolSummary": "Approval probe",
                      "WaitMsBeforeAsync": 5000})
    r.type(f"STUB:CALL run_command {cmd}")
    r.keys("Enter")
    if r.wait("Run this command?", 30):
        time.sleep(1)
        shot(r, "needs_footer")
        r.keys("M-[")
        time.sleep(3)
        shot(r, "needs_av")
        r.keys("Escape")
        time.sleep(1.5)
        r.keys("Enter")
        r.wait("stub answer done", 30)
        time.sleep(2)
        shot(r, "needs_done")
    else:
        print(label, cols, "no approval prompt shown")
finally:
    r.close()
time.sleep(1)
for tag, args, cfg in (("direct", ["agentview"], None), ("onstart", [], {"agentViewOnStart": True})):
    if cfg:
        path = os.path.join(home, ".gemini", "antigravity-cli", "settings.json")
        cur = json.load(open(path))
        cur.update(cfg)
        common.write_json(path, cur)
    x = Agy(label, f"{name}-{tag}", port + 1, binp, args=args, size=(cols, rows), home=home)
    try:
        time.sleep(7)
        shot(x, tag)
    finally:
        x.close()
