"""Antigravity's `ask_question` dialog and a turn of parallel tool calls, offline.

    python3 -I scripts/verify-cli/antigravity/ask.py <label> <bin> <port> [cols] [rows]
    → tmp/verify-cli/antigravity/<label>/ask<cols>/*.esc, stub.jsonl, steps.txt

First a turn whose stub calls `ask_question` with two questions: eight long
choices, then a multi-select (`q1`, `q1_down` six rows down, `q2`, `q_review`,
`answered`), what the phone's `readLiveQuestion` reads. 1.6.2 made long choice
lists scroll; give a short pane (80 18, 44 24) to see it. Then a turn of three
`read_file` calls in one model response (`STUB:PAR`, run at once since 1.6.2)
and a print of every step row of the conversation (type, status, call id,
tool), what `google_chat::agy_steps` matches results to calls by
(`parallel`). Replay two labels with `parsers/frames.probe.ts`.
"""
import glob
import json
import os
import sqlite3
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from agy import Agy, common  # noqa: E402

if len(sys.argv) < 4:
    sys.exit(__doc__)
label, binp, port = sys.argv[1], common.binary(sys.argv[2]), int(sys.argv[3])
cols = int(sys.argv[4]) if len(sys.argv) > 4 else 80
rows = int(sys.argv[5]) if len(sys.argv) > 5 else 30
name = f"ask{cols}"

r = Agy(label, name, port, binp, size=(cols, rows))
try:
    for n in (1, 2, 3):
        with open(os.path.join(r.work, f"f{n}.txt"), "w") as f:
            f.write(f"file number {n}\n")
    r.first_run()
    r.wait("? for shortcuts", 30)
    first = [f"Choice {n}: keep the reader as it is and add one more fallback row for width {n * 10}" for n in range(1, 9)]
    ask = {"questions": [
        {"question": "Which way should the footer reader go when the pane is narrow?", "options": first},
        {"question": "Which checks should run?", "options": ["unit tests", "type check", "lint"], "is_multi_select": True},
    ]}
    r.type("STUB:CALL ask_question " + json.dumps(ask))
    r.keys("Enter")
    r.wait("Write-in", 30)
    time.sleep(1.5)
    r.cap("q1")
    r.keys(*["Down"] * 6, pause=0.3)
    time.sleep(0.5)
    r.cap("q1_down")
    r.keys("Enter")
    time.sleep(1.5)
    r.cap("q2")
    r.keys("Space", "Down", "Space", pause=0.4)
    r.cap("q2_ticked")
    r.keys("Enter")
    time.sleep(1.5)
    r.cap("q_review")
    r.keys("Enter")
    r.wait("stub answer done", 20)
    time.sleep(1)
    r.cap("answered")
    calls = " ;; ".join(f'read_file {json.dumps({"Path": os.path.join(r.work, f"f{n}.txt")})}' for n in (1, 2, 3))
    r.type("STUB:PAR " + calls)
    r.keys("Enter")
    time.sleep(6)
    r.cap("parallel")
    for key in ("q1", "q1_down", "q2", "q_review", "parallel"):
        frame = os.path.join(r.out, f"{key}@{cols}x{rows}.esc")
        print(f"--- {label} {cols} {key}")
        import re
        with open(frame) as f:
            print("\n".join(l.rstrip() for l in re.sub(r"\x1b\[[0-9;]*m", "", f.read()).splitlines() if l.strip()))
    with open(os.path.join(r.out, "steps.txt"), "w") as out:
        for db in sorted(glob.glob(os.path.join(r.home, ".gemini", "antigravity-cli", "conversations", "*.db"))):
            conn = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
            for idx, kind, status, payload in conn.execute("SELECT idx, step_type, status, step_payload FROM steps ORDER BY idx"):
                payload = payload or b""
                found = sorted(set(re.findall(rb"ask_question|read_file|f[123]\.txt|Choice 7|unit tests", payload)))
                line = f"{idx} type={kind} status={status} len={len(payload)} {b' '.join(found).decode()}"
                out.write(line + "\n")
                print(line)
finally:
    r.close()
