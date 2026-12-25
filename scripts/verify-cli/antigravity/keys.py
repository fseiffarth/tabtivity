"""The keys the phone's question and approval cards send, on the real dialog, offline.

    python3 -I scripts/verify-cli/antigravity/keys.py <label> <bin> <port> [cols] [rows]
    → tmp/verify-cli/antigravity/<label>/keys<cols>/*.esc

What `antigravityRows` (mobile-web/src/terminal/selectAgents.ts) assumes:
on a multi-select question Space ticks and Enter on a box sends (`multi`),
`Write-in...` opens a text field on Enter, on a single-select question
(`write`) and on a multi-select one (`multi_write`), and a digit picks a row
(`digit`). Each case prints the answer rows the transcript then shows. Last, a
`run_command` approval with a long command, for the wrapped "always allow"
rows (`approval`), answered No by its last row.
"""
import json
import os
import re
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from agy import Agy, common  # noqa: E402

if len(sys.argv) < 4:
    sys.exit(__doc__)
label, binp, port = sys.argv[1], common.binary(sys.argv[2]), int(sys.argv[3])
cols = int(sys.argv[4]) if len(sys.argv) > 4 else 80
rows = int(sys.argv[5]) if len(sys.argv) > 5 else 30

r = Agy(label, f"keys{cols}", port, binp, size=(cols, rows))


def show(key):
    r.cap(key)
    lines = [ln.rstrip() for ln in r.plain().splitlines() if ln.strip()]
    print(f"--- {label} {cols} {key}")
    print("\n".join(lines[-16:]))


def ask(question, options, multi=False):
    q = {"question": question, "options": options}
    if multi:
        q["is_multi_select"] = True
    r.type("/clear")
    r.keys("Enter")
    time.sleep(2)
    r.type("STUB:CALL ask_question " + json.dumps({"questions": [q]}))
    r.keys("Enter")
    r.wait("Skip", 30)
    time.sleep(1.5)


def keys(*names):
    for name in names:
        r.keys(name, pause=0.4)
    time.sleep(1.2)


try:
    r.first_run()
    r.wait("? for shortcuts", 30)

    ask("Which checks should run?", ["unit tests", "type check", "lint"], multi=True)
    show("multi")
    keys("Down", "Space", "Down", "Space")
    show("multi_ticked")
    keys("Down")
    show("multi_on_write_in")
    keys("Up", "Up", "Up", "Enter")
    show("multi_sent")

    ask("Which one?", ["left", "right"])
    keys("Down", "Down", "Enter")
    show("write_field")
    r.type("neither of them")
    keys("Enter")
    show("write_sent")

    ask("Which extras?", ["docs", "tests"], multi=True)
    keys("Down", "Down", "Enter")
    show("multi_write_field")
    r.type("changelog")
    keys("Enter")
    show("multi_write_typed")
    keys("Up", "Up", "Enter")
    show("multi_write_sent")

    ask("Which side?", ["left", "right"])
    keys("2")
    show("digit")

    r.type("/clear")
    r.keys("Enter")
    time.sleep(2)
    command = "printf '%s\\n' " + " ".join(f"word-number-{n:02d}" for n in range(1, 9))
    r.type("STUB:CALL run_command " + json.dumps({"CommandLine": command, "toolSummary": "Print words", "WaitMsBeforeAsync": 5000}))
    r.keys("Enter")
    r.wait("esc to cancel", 30)
    time.sleep(2.5)
    show("approval")
    listed = [int(m) for m in re.findall(r"^\s*>?\s*(\d)\. ", r.plain(), re.M)]
    keys(*["Down"] * (max(listed, default=1) - 1), "Enter")
    show("approval_refused")
finally:
    r.close()
