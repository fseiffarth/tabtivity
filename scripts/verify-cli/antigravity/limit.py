"""How a quota or limit error ends an Antigravity turn, offline.

    python3 scripts/verify-cli/antigravity/limit.py <label> <bin> <port> [status] [body.json]
    → tmp/verify-cli/antigravity/<label>/limit<status>/*.esc, stub.jsonl

One plain turn, then a turn the stub answers with HTTP <status> (default 429,
`RESOURCE_EXHAUSTED`; `body.json` replaces the answer's `error` object, for an
`ErrorInfo` reason). Frames every 10 s until the turn ends (`final`) or 300 s
pass, and the count of model requests (the CLI's retries). Prints the screen
rows that carry the error, which is what `src/lib/agents/limitHandoff.ts`
reads: a row it should take for an exhaustion notice must start with the
notice itself (`You have exhausted your quota`, `… usage limit reached`).
"""
import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from agy import Agy, common  # noqa: E402

label, binp, port = sys.argv[1], sys.argv[2], int(sys.argv[3])
status = sys.argv[4] if len(sys.argv) > 4 else "429"
if len(sys.argv) > 5:
    os.environ["STUB_FAIL_BODY"] = os.path.abspath(sys.argv[5])
name = f"limit{status}"
r = Agy(label, name, port, common.binary(binp), size=(100, 30))
try:
    r.first_run()
    r.wait("? for shortcuts")
    time.sleep(2)
    r.type("plain turn")
    r.keys("Enter")
    r.wait("stub answer done", 20)
    time.sleep(1)
    r.type(f"STUB:FAIL {status} limit turn")
    r.keys("Enter")
    ended = False
    for i in range(30):
        time.sleep(10)
        r.cap(f"t{(i + 1) * 10:03d}")
        tail = r.plain().rstrip().splitlines()[-3:]
        if any("esc to" in line.lower() or "working" in line.lower() for line in tail):
            continue
        ended = True
        break
    r.cap("final")
    posts = [json.loads(l) for l in open(os.path.join(r.out, "stub.jsonl")) if l.startswith('{"POST"')]
    print(label, f"status {status} ended={ended} model requests={len(posts)}")
    screen = r.plain().splitlines()
    start = max((i for i, l in enumerate(screen) if "limit turn" in l), default=0)
    for line in screen[start:]:
        if line.strip() and not line.startswith("─"):
            print("   |", line.rstrip())
finally:
    r.close()
