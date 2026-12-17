"""Two levels of subagents (2.6.0 raises the default nesting depth from 1 to 2).

    python3 scripts/verify-cli/opencode/nested.py <label> <bin> <port>
    → tmp/verify-cli/opencode/<label>/nested/{after,mid}@120x40.esc, stub.jsonl

The stub makes the main turn call `subagent`; that child's prompt carries a
second `STUB:CALL subagent`, so the child spawns a grandchild when its
`subagent` tool is offered (2.5.1 offers it no `subagent`, 2.6.1 does). Prints
the tools each session was offered, the store's session tree (`parent_id`
chain, depth), the word the session plugin left in the tab's `<uid>.turn`
(must end `done`, never moved by a child) and the live record (must still name
the main session), and what the app's store reader would call a subagent.
"""
import json
import os
import sqlite3
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import oc  # noqa: E402
from oc import common  # noqa: E402

label, binp, port = sys.argv[1], sys.argv[2], int(sys.argv[3])
out = common.out_dir("opencode", label, "nested")
home = common.out_dir("opencode", label, "h-nested")
work = common.out_dir("opencode", label, "h-nested", "work")
env, live = oc.home_env(home, oc.stub_config(port, permission={"*": "allow"}))
log = os.path.join(out, "stub.jsonl")
if os.path.exists(log):
    os.remove(log)
stub = common.start_stub("stub_openai.py", port, log)
t = common.Tui(out, [binp, "--standalone"], work, env)
grand = "STUB:CALL subagent " + json.dumps({"description": "grandchild", "prompt": "say hi from the grandchild", "agent": "general"})
child = "STUB:CALL subagent " + json.dumps({"description": "child", "prompt": grand, "agent": "general"})
try:
    print(label, "ready", t.wait("stub", 30))
    time.sleep(3)
    t.type(child)
    t.keys("Enter")
    time.sleep(8)
    t.cap("mid")
    time.sleep(14)
    t.cap("after")
    reqs = [x for x in oc.reqs(log) if "tools" in x]
    for x in reqs:
        if x["tools"] and x["last_role"] == "user":
            print(label, "turn", repr(x["prompt"][:60]), "subagent offered:", "subagent" in x["tools"])
    db = os.path.join(home, ".local", "share", "opencode", "opencode.db")
    c = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
    rows = c.execute("select id, parent_id, title, agent from session_v2").fetchall()
    byid = {r[0]: r for r in rows}

    def depth(i):
        return 0 if byid[i][1] is None else 1 + depth(byid[i][1])
    print(label, "sessions", [(depth(r[0]), r[2], r[3]) for r in rows])
    rec = [os.path.join(d, f) for d, _, fs in os.walk(os.path.join(home, "live_sessions")) for f in fs]
    for p in sorted(rec):
        print(label, "live", os.path.basename(p), open(p).read().strip()[:80])
finally:
    t.close()
    stub.terminate()
