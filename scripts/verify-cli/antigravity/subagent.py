"""Antigravity's footer while a subagent runs (1.6.1: `1 subagent` / `N subagents` plus a `/agents` hint), offline.

    python3 -I scripts/verify-cli/antigravity/subagent.py <label> <bin> <port> [cols] [rows]
    → tmp/verify-cli/antigravity/<label>/subagent<cols>/*.esc, stub.jsonl

On the stub (a dummy key) one `define_subagent` turn, then an `invoke_subagent`
whose prompt carries `STUB:SLOW 40`, so the subagent's model call outlasts the
captures: `running` (the footer and the box with the subagent working, what
`antigravityFooter` and the Reader's live view must read past), `done` (after
it answered) and `needs` (a second subagent whose tool waits on an approval). Prints, per frame, whether `? for shortcuts` (the footer's left
edge) is on screen and the footer row. Frames feed parsers/frames.probe.ts.
<bin> must be a read-only copy (agy.py says why).
"""
import json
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
name = f"subagent{cols}"


def shot(r, tag):
    f = r.cap(tag)
    foot = [ln for ln in f.splitlines() if "shortcuts" in ln or "subagent" in ln]
    print(f"{label} {cols}x{rows} {tag}: footer={'? for shortcuts' in f} rows={foot}")


r = Agy(label, name, port, binp, size=(cols, rows))
try:
    r.first_run()
    r.wait("? for shortcuts", 30)
    time.sleep(1)
    d = json.dumps({"Name": "probe", "Description": "Probe helper", "SystemPrompt": "Say hi."})
    r.type(f"STUB:CALL define_subagent {d}")
    r.keys("Enter")
    r.wait("stub answer done", 40)
    time.sleep(2)
    s = json.dumps({"TypeName": "probe", "Role": "Probe helper", "Prompt": "say hi STUB:SLOW 40"})
    r.type(f"STUB:CALL invoke_subagent {s}")
    r.keys("Enter")
    time.sleep(8)
    shot(r, "running")
    time.sleep(2)
    shot(r, "running2")
    r.wait("stub answer done", 70)
    time.sleep(3)
    shot(r, "done")
    # The subagent's own tool waiting on an approval: the footer then carries
    # both tails (`… · 1 subagent · /agents` and the Agent View's counter).
    cmd = json.dumps({"CommandLine": "echo approved > approved.out", "toolSummary": "Approval probe",
                      "WaitMsBeforeAsync": 5000})
    s2 = json.dumps({"TypeName": "probe", "Role": "Probe helper", "Prompt": f"STUB:CALL run_command {cmd}"})
    r.type(f"STUB:CALL invoke_subagent {s2}")
    r.keys("Enter")
    time.sleep(10)
    shot(r, "needs")
finally:
    r.close()
